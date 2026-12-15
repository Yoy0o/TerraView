/**
 * Checks that the published declarations (`dist/types/index.d.ts`, after
 * `build:types`) export exactly what the package entry (`src/index.ts`) does,
 * and the same for each sub path entry (`terra-viewer/effects`, `terra-viewer/weather`).
 *
 * `stripInternal` drops any declaration whose leading comment contains the
 * text of the internal tag, even in prose or backticks; a comment above an
 * export statement can silently strip a public export (it happened to
 * `GeoViewer`). `tsconfig.dts.json` cannot see that: a declaration file with
 * an export missing is still valid.
 *
 *   node scripts/check-dts.mjs
 */
import { resolve } from 'node:path';
import ts from 'typescript';

const root = resolve(import.meta.dirname, '..');
/** [source entry, published declaration] per package entry. */
const ENTRIES = [
  ['src/index.ts', 'dist/types/index.d.ts'],
  ['src/effects/index.ts', 'dist/types/effects/index.d.ts'],
  ['src/weather/index.ts', 'dist/types/weather/index.d.ts'],
].map(([s, d]) => [resolve(root, s), resolve(root, d), d]);

const program = ts.createProgram(ENTRIES.flatMap(([s, d]) => [s, d]), {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  noEmit: true,
  skipLibCheck: true,
  types: [],
});
const checker = program.getTypeChecker();

function exportsOf(file) {
  const sf = program.getSourceFile(file);
  if (!sf) throw new Error(`cannot read ${file}`);
  const symbol = checker.getSymbolAtLocation(sf);
  if (!symbol) throw new Error(`${file} is not a module`);
  return new Set(checker.getExportsOfModule(symbol).map((s) => s.getName()));
}

let failed = false;
for (const [source, published, name] of ENTRIES) {
  const want = exportsOf(source);
  const got = exportsOf(published);
  const missing = [...want].filter((n) => !got.has(n)).sort();
  const extra = [...got].filter((n) => !want.has(n)).sort();
  if (missing.length || extra.length) {
    failed = true;
    if (missing.length) console.error(`✗ missing from ${name}: ${missing.join(', ')}`);
    if (extra.length) console.error(`✗ only in ${name}: ${extra.join(', ')}`);
  } else {
    console.log(`✓ ${name} exports the same ${want.size} names as its source entry`);
  }
}
if (failed) {
  console.error('  A leading comment with the internal tag text strips the declaration it precedes (stripInternal).');
  process.exit(1);
}
