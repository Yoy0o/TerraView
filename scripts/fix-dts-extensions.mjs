/**
 * Adds explicit extensions to the relative imports of the emitted declarations (`build:types`,
 * right after `tsc -p tsconfig.build.json`).
 *
 * The sources import without extensions (`'./Globe'`), and tsc keeps them as written. Hosts on
 * `moduleResolution: bundler` or `node10` resolve that; `node16` / `nodenext` do not (ES module
 * rules want the file name), so every type behind such an import silently became `any` there.
 * Each relative specifier in dist/types becomes `./x.js` (for x.d.ts) or `./x/index.js` (for a
 * folder); a specifier that matches neither fails the build rather than ship a broken import.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const types = join(root, 'dist', 'types');

function listDeclarations(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return listDeclarations(path);
    return path.endsWith('.d.ts') ? [path] : [];
  });
}

// `from '…'` (import / export … from), `import('…')` (inline type imports), `import '…'` (side effect).
const SPECIFIER = /(\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]*)\2/g;

if (!existsSync(types)) throw new Error('dist/types is missing: run `tsc -p tsconfig.build.json` first');

let files = 0;
let rewritten = 0;
const broken = [];
for (const file of listDeclarations(types)) {
  const source = readFileSync(file, 'utf8');
  const output = source.replace(SPECIFIER, (match, lead, quote, spec) => {
    if (/\.(js|mjs|cjs|json)$/.test(spec)) return match;
    const target = resolve(dirname(file), spec);
    let fixed;
    if (existsSync(`${target}.d.ts`)) fixed = `${spec}.js`;
    else if (existsSync(join(target, 'index.d.ts'))) fixed = `${spec}/index.js`;
    else {
      broken.push(`${file.slice(types.length + 1)}: ${spec}`);
      return match;
    }
    rewritten++;
    return `${lead}${quote}${fixed}${quote}`;
  });
  if (output !== source) {
    writeFileSync(file, output);
    files++;
  }
}

if (broken.length) {
  console.error(`✗ relative imports with no declaration behind them:\n  ${broken.join('\n  ')}`);
  process.exit(1);
}
console.log(`✓ dist/types: ${rewritten} relative imports in ${files} files now name their .js file`);
