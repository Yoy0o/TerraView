/**
 * Checks the package the way a host application gets it (`npm run check:package`, CI, release).
 *
 *   1. `npm pack` the current build (run `npm run build` first) and inspect the tarball:
 *      entry, stylesheet, workers and declarations are in; sources, tests and the demo are out;
 *      three.js is imported, not bundled.
 *      Each output file must stay within its size budget (`BUDGETS` below).
 *   2. Install the tarball into a fresh copy of scripts/host-fixture with the pinned three /
 *      3d-tiles-renderer / Vite versions, then type-check that host under each `moduleResolution`
 *      a host may use (`bundler`, `node10`, `node16`) and build it.
 *
 * Needs network access for step 2 (`--no-host` skips it). Works in a temp folder, removed at the end;
 * `--keep-host <dir>` first copies the built host (its dist/) to <dir>, relative to the repository,
 * for the browser smoke test (tests/e2e/host.e2e.ts, `npm run smoke`).
 */
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

/**
 * Size budgets (KiB, unminified as shipped; gzip at the default level) for the files a host
 * downloads. Set about 10% above the sizes of 2026-11-12 (entry 652 / 242, tile worker 197 / 102)
 * so that accidental growth (a bundled dependency, a duplicated table) fails the check. Raising a
 * budget on purpose is fine: say why in the commit and in docs/agents/roadmap.md §0.2 P1.6.
 * Keys match the start of the file name under dist/ (workers carry a content hash).
 */
const BUDGETS = [
  // 2026-11-23: 800 → 880 for the Gaussian splat layers and level bindings (entry 800.4 / 243.1 then);
  // 860 on main for the volumetric clouds. Both merged (2026-11-24): entry 874.7 / 265.6.
  // 2026-11-27: 880 → 920, gzip 270 → 280 for the persistent tile cache (IndexedDB store), the
  // worker request slots and the tile-loading changes of the C batch: entry 890.6 / 270.3 then.
  { file: 'terraview.js', raw: 920, gzip: 280 },
  // 2026-11-25 (0.2.0 release prep): budgets with more than ~10% headroom tightened to about
  // 110% of the current size (css 8.3 / 2.6, vector 24.8 / 8.1, cluster 6.9 / 2.9, noise 6.8 / 2.8).
  { file: 'terraview.css', raw: 10, gzip: 3.2 },
  // 2026-12-09: the terra-viewer/effects subpath (scans, walls, lines, bloom, LUT): 57.5 / 17.3.
  { file: 'effects.js', raw: 64, gzip: 19.5 },
  // 2026-12-15: the terra-viewer/weather subpath, the clouds moved out of the entry (M4.10 W0): 70.7 / 22.7
  // (the entry went 914.2 / 270.0 → 849.1 / 259.4; its budget is kept for the environment hooks of phase 1).
  // 2026-12-15: 78 → 120, gzip 25 → 38 for weather phase 1 (one weather state with presets and
  // transitions, rain and snow with the far rain curtain): 107.7 / 33.2 then; the entry grew to
  // 855.9 / 259.9 for the fog and sky cover hooks, within its budget.
  { file: 'weather.js', raw: 120, gzip: 38 },
  { file: 'assets/tileMesh.worker', raw: 220, gzip: 115 },
  { file: 'assets/vector.worker', raw: 28, gzip: 9.2 },
  { file: 'assets/clusterTree.worker', raw: 8, gzip: 3.4 },
  { file: 'assets/cloudNoise.worker', raw: 8, gzip: 3.4 },
  // Gaussian splat decoders (2026-11-22: 30.4 / 9.6).
  { file: 'assets/splat.worker', raw: 34, gzip: 11 },
];

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const withHost = !process.argv.includes('--no-host');
const keepIndex = process.argv.indexOf('--keep-host');
const keepHost = keepIndex > 0 ? process.argv[keepIndex + 1] : null;
if (keepIndex > 0 && (!keepHost || keepHost.startsWith('--'))) throw new Error('--keep-host needs a directory');
const work = mkdtempSync(join(tmpdir(), 'terraview-check-'));

/** Runs through the shell (npm and npx are .cmd shims on Windows); arguments with spaces are quoted. */
function run(command, args, cwd) {
  const line = [command, ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');
  return execSync(line, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function fail(message) {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
}

function listFiles(dir, base = dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path, base) : [path.slice(base.length + 1).replace(/\\/g, '/')];
  });
}

try {
  if (!existsSync(join(root, 'dist', 'terraview.js'))) throw new Error('dist/ is missing: run `npm run build` first');

  // ---------------------------------------------------------------- 1. tarball
  const packed = JSON.parse(run('npm', ['pack', '--json', '--pack-destination', work], root));
  const tarball = join(work, packed[0].filename);
  const files = packed[0].files.map((f) => f.path);
  const required = ['package.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'dist/terraview.js', 'dist/terraview.css', 'dist/types/index.d.ts', 'dist/effects.js', 'dist/types/effects/index.d.ts', 'dist/weather.js', 'dist/types/weather/index.d.ts'];
  for (const path of required) if (!files.includes(path)) fail(`tarball is missing ${path}`);
  for (const worker of ['tileMesh', 'vector', 'clusterTree', 'cloudNoise']) {
    if (!files.some((f) => f.startsWith(`dist/assets/${worker}.worker`) && f.endsWith('.js'))) fail(`tarball is missing the ${worker} worker`);
  }
  const leaked = files.filter((f) => /^(src|demo|tests|scripts|docs|node_modules)\//.test(f) || /\.env/.test(f));
  if (leaked.length) fail(`tarball contains files that must not ship: ${leaked.slice(0, 5).join(', ')}`);

  const entry = readFileSync(join(root, 'dist', 'terraview.js'), 'utf8');
  if (!/from "three"/.test(entry)) fail('dist/terraview.js does not import three (it must stay external)');
  if (/class WebGPURenderer\b|class Object3D\b/.test(entry)) fail('three.js is bundled into dist/terraview.js');
  const exported = pkg.exports?.['.']?.import;
  if (exported !== './dist/terraview.js') fail(`package.json exports["."].import is ${exported}`);
  // The subpaths use the viewer through the package name: one viewer (and one three) per page.
  for (const sub of ['effects', 'weather']) {
    const code = readFileSync(join(root, 'dist', `${sub}.js`), 'utf8');
    if (!/from "terra-viewer"/.test(code)) fail(`dist/${sub}.js does not import terra-viewer (it must stay external)`);
    if (/class GeoViewer\b|class WebGPURenderer\b|class Object3D\b/.test(code)) fail(`the viewer or three.js is bundled into dist/${sub}.js`);
    if (pkg.exports?.[`./${sub}`]?.import !== `./dist/${sub}.js`) fail(`package.json exports["./${sub}"].import is not ./dist/${sub}.js`);
  }
  console.log(`✓ tarball ${packed[0].filename}: ${files.length} files, ${(packed[0].size / 1024).toFixed(0)} kB packed, entry ${(entry.length / 1024).toFixed(0)} kB`);

  // Size budgets, measured on dist/ (the same bytes as in the tarball).
  const distFiles = listFiles(join(root, 'dist')).filter((f) => !f.endsWith('.map') && !f.startsWith('types/'));
  const rows = [];
  for (const budget of BUDGETS) {
    const matches = distFiles.filter((f) => f.startsWith(budget.file) && /\.(js|css)$/.test(f));
    if (matches.length !== 1) {
      fail(`size budget ${budget.file}: expected one file in dist/, found ${matches.length}`);
      continue;
    }
    const bytes = readFileSync(join(root, 'dist', matches[0]));
    const raw = bytes.length / 1024;
    const gzip = gzipSync(bytes).length / 1024;
    const over = raw > budget.raw || gzip > budget.gzip;
    if (over) fail(`${matches[0]} is ${raw.toFixed(1)} KiB (gzip ${gzip.toFixed(1)}), budget ${budget.raw} (gzip ${budget.gzip})`);
    rows.push(`| ${matches[0]} | ${raw.toFixed(1)} / ${budget.raw} | ${gzip.toFixed(1)} / ${budget.gzip} | ${over ? '✗' : '✓'} |`);
  }
  console.log(['', '| file | KiB / budget | gzip KiB / budget | |', '| --- | --- | --- | --- |', ...rows, ''].join('\n'));
  if (process.env.GITHUB_STEP_SUMMARY) {
    writeFileSync(process.env.GITHUB_STEP_SUMMARY, ['### Package size', '', '| file | KiB / budget | gzip KiB / budget | |', '| --- | --- | --- | --- |', ...rows, ''].join('\n'), { flag: 'a' });
  }

  // ---------------------------------------------------------------- 2. host project
  if (withHost && !process.exitCode) {
    const host = join(work, 'host');
    cpSync(join(root, 'scripts', 'host-fixture'), host, { recursive: true });
    cpSync(join(root, 'docs', 'examples', 'sample-office.building.json'), join(host, 'public', 'sample-office.building.json'));
    const dev = pkg.devDependencies;
    writeFileSync(
      join(host, 'package.json'),
      JSON.stringify(
        {
          name: 'terraview-host-check',
          private: true,
          type: 'module',
          dependencies: { [pkg.name]: `file:${tarball.replace(/\\/g, '/')}`, three: dev.three, '3d-tiles-renderer': dev['3d-tiles-renderer'] },
          devDependencies: { '@types/three': dev['@types/three'], typescript: dev.typescript, vite: dev.vite },
        },
        null,
        2,
      ),
    );
    // Same peer-dependency resolution as this repository (.npmrc).
    writeFileSync(join(host, '.npmrc'), 'legacy-peer-deps=true\n');
    run('npm', ['install', '--no-audit', '--no-fund'], host);
    run('npx', ['tsc', '--noEmit'], host);
    // Hosts on the older `moduleResolution: node10` ignore `exports`: they find the sub path
    // declarations (terra-viewer/effects, terra-viewer/weather) only through `typesVersions` in package.json.
    run('npx', ['tsc', '--noEmit', '--moduleResolution', 'node10'], host);
    // node16 / nodenext follow ES module rules: relative imports in the declarations must name their
    // file (scripts/fix-dts-extensions.mjs). With the host's skipLibCheck a miss inside the package
    // only turns its types into `any`, so this pass checks the declarations too (three's and
    // 3d-tiles-renderer's pass under node16; under node10 they do not, which is theirs to fix).
    run('npx', ['tsc', '--noEmit', '--module', 'node16', '--moduleResolution', 'node16', '--skipLibCheck', 'false'], host);
    run('npx', ['vite', 'build'], host);

    const built = listFiles(join(host, 'dist'));
    for (const worker of ['tileMesh', 'vector', 'clusterTree', 'cloudNoise']) {
      if (!built.some((f) => f.includes(`${worker}.worker`))) fail(`host build did not emit the ${worker} worker`);
    }
    if (!built.some((f) => f.endsWith('.css'))) fail('host build has no stylesheet');
    const installed = existsSync(join(host, 'node_modules', pkg.name, 'node_modules', 'three'));
    if (installed) fail('the package brought its own copy of three into the host');
    if (!process.exitCode) console.log(`✓ host project: installed ${pkg.name}, type-checked, built (${built.length} files)`);
    if (keepHost && !process.exitCode) {
      const target = resolve(root, keepHost);
      rmSync(target, { recursive: true, force: true });
      cpSync(join(host, 'dist'), target, { recursive: true });
      console.log(`✓ host build kept in ${target}`);
    }
  }
} catch (err) {
  // `run` captures stdout (where tsc and vite print their errors): show it, or the failure says only "Command failed".
  const stdout = /** @type {{ stdout?: unknown }} */ (err).stdout;
  if (typeof stdout === 'string' && stdout.trim()) console.error(stdout.trimEnd());
  fail(err instanceof Error ? err.message : String(err));
} finally {
  rmSync(work, { recursive: true, force: true });
}
