/**
 * Library build of the SDK (`npm run build:lib`) and the Vitest setup.
 * The demo application has its own config: vite.demo.config.ts.
 *
 * - three and 3d-tiles-renderer stay external (peer dependencies), including
 *   their sub paths (`three/webgpu`, `three/tsl`, `three/addons/*`,
 *   `3d-tiles-renderer/plugins`), so a host that uses three itself gets one copy.
 * - Workers are emitted as separate files next to the entry and referenced with
 *   `new URL(..., import.meta.url)`, which Vite, webpack 5 and Rollup hosts resolve.
 * - The stylesheet is copied as dist/terraview.css (`terra-viewer/style.css`).
 * - Sub path entries are separate files: `terra-viewer/effects` is dist/effects.js, `terra-viewer/weather`
 *   dist/weather.js (with the cloud noise Worker). They use the
 *   SDK only through its public entry (`import … from 'terra-viewer'`), which stays external
 *   there: a host gets one copy of the viewer, and hosts that do not import them pay nothing.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const entry = fileURLToPath(new URL('./src/index.ts', import.meta.url));
const effectsEntry = fileURLToPath(new URL('./src/effects/index.ts', import.meta.url));
const weatherEntry = fileURLToPath(new URL('./src/weather/index.ts', import.meta.url));
const styleSheet = fileURLToPath(new URL('./src/style.css', import.meta.url));

/** Emits the hand-written SDK stylesheet unchanged: hosts import it on their own. */
function sdkStyleSheet(): Plugin {
  return {
    name: 'terraview:style',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'terraview.css', source: readFileSync(styleSheet, 'utf8') });
    },
  };
}

export default defineConfig({
  base: './',
  resolve: {
    // Vitest: tests import the sources; the sub paths first (a plain 'terra-viewer' alias would also rewrite it).
    alias: [
      { find: /^terra-viewer\/effects$/, replacement: effectsEntry },
      { find: /^terra-viewer\/weather$/, replacement: weatherEntry },
      { find: /^terra-viewer$/, replacement: entry },
    ],
  },
  plugins: [sdkStyleSheet()],
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: true,
    minify: false,
    lib: {
      entry: { terraview: entry, effects: effectsEntry, weather: weatherEntry },
      formats: ['es'],
      fileName: (_format, name) => `${name}.js`,
    },
    rollupOptions: {
      // 'terra-viewer' is tested before the alias resolves it: in the sub path entries it stays an import of the package.
      external: [/^three($|\/)/, /^3d-tiles-renderer($|\/)/, /^terra-viewer($|\/)/],
    },
  },
  worker: {
    format: 'es',
  },
});
