// Host application used by scripts/check-package.mjs: it sees the SDK only as the installed
// package, with two viewers that do not fill the window.
import 'terra-viewer/style.css';
import { AWS_TERRARIUM, COLOR_GRADING_PRESETS, GeoViewer, IMAGERY_PRESETS, type BuildingDoc, type GeoViewerOptions } from 'terra-viewer';
import { effectKit } from 'terra-viewer/effects';
import { weatherKit } from 'terra-viewer/weather';

async function start(id: string, view: GeoViewerOptions['initialView']): Promise<GeoViewer> {
  return GeoViewer.create({
    container: document.getElementById(id)!,
    imagery: IMAGERY_PRESETS[0].create(),
    terrain: AWS_TERRARIUM,
    initialView: view,
    // ?webgl: the browser smoke test (tests/e2e/host.e2e.ts) runs both backends.
    forceWebGL: new URLSearchParams(location.search).has('webgl'),
  });
}

const left = await start('left', { longitude: 116.39, latitude: 39.9, height: 4000, heading: 20, pitch: -40 });
const right = await start('right', { longitude: 112, latitude: 26, height: 1.75e7 });
// Still supersampling is on by default; the right viewer also uses the grading options (packed types).
right.supersampling.set({ samples: 12 });
right.colorGrading.set(COLOR_GRADING_PRESETS.vivid);

left.addPoints({
  data: [
    { lon: 116.3972, lat: 39.9163, name: 'Forbidden City', status: 'alarm' },
    { lon: 116.4074, lat: 39.9042, name: 'Wangfujing', status: 'ok' },
  ],
  cluster: false,
  style: { style: 'poi', title: '{name}' },
  rules: [{ when: { status: 'alarm' }, style: { style: 'pulse', color: '#ff4d4f' } }],
});

// The effects subpath (packed separately, the viewer stays one copy). Left: paused, so the view
// still becomes still and supersamples (tests/e2e/host.e2e.ts); right: animated, with bloom and a LUT.
const leftFx = effectKit(left);
leftFx.addScan({ type: 'circle', center: [116.3972, 39.9163], radius: 600 });
leftFx.addWall({ positions: [[116.393, 39.912], [116.401, 39.912], [116.401, 39.92], [116.393, 39.92]], closed: true, height: 30 });
leftFx.addFlyLines({ lines: [{ from: [116.3972, 39.9163], to: [116.4074, 39.9042] }] });
leftFx.paused = true;
const rightFx = effectKit(right);
rightFx.addScan({ type: 'radar', center: [116.3975, 39.999], radius: 120 });
rightFx.addFlowLines({ lines: [{ positions: [[116.3965, 39.9985], [116.3985, 39.9995]] }] });
rightFx.bloom.set({ enabled: true });
rightFx.lut.set({ table: 'tech', intensity: 0.5 });
// The weather subpath (packed separately, with its cloud noise Worker): clouds on the right viewer.
const rightWeather = weatherKit(right);
rightWeather.clouds.set({ visible: true, coverage: 0.6 });

const doc = (await (await fetch('/sample-office.building.json')).json()) as BuildingDoc;
const building = right.indoor.add(doc);
void right.indoor.enter(building);
right.interaction.on('click', (e) => console.log('click', e.object?.name ?? e.kind), { tag: 'host' });

// Load-state and error events, as a host would watch them (read by tests/e2e/host.e2e.ts).
const hostEvents = { idle: { left: 0, right: 0 }, errors: [] as string[] };
for (const [name, viewer] of [['left', left], ['right', right]] as const) {
  viewer.events.on('idle', () => hostEvents.idle[name]++);
  viewer.events.on('error', ({ source, error }) => hostEvents.errors.push(`${name} ${source}: ${error.message}`));
}

Object.assign(window, { left, right, hostEvents, leftFx, rightFx, rightWeather });
