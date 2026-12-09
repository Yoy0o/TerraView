// The effects kit (terra-viewer/effects): its pure rules (effectMath) and the kit's wiring to a viewer.
import { PerspectiveCamera, Scene, Vector3, Vector4 } from 'three';
import { describe, expect, it } from 'vitest';
import { Ellipsoid, TerraViewError, type GeoViewer, type PostEffect, type ViewerExtension } from 'terra-viewer';
import { effectKit, type ScanLayer } from 'terra-viewer/effects';
import {
  arcLift,
  band,
  cometHead,
  cometValue,
  cyclePhase,
  densifyPath,
  greatCircle,
  linePhase,
  LUT_SIZE,
  lutPresetColor,
  lutPresetData,
  normalizeEffectFrameRate,
  scanEdge,
  scanValue,
  stripArrays,
  surfaceDistance,
  wallArrays,
  wrap,
  type ScanShape,
} from '../src/effects/effectMath';

describe('effect clock', () => {
  it('wraps phases and holds them with period 0', () => {
    expect(cyclePhase(0, 2)).toBe(0);
    expect(cyclePhase(3, 2)).toBeCloseTo(0.5);
    expect(cyclePhase(3, 2, 0.75)).toBeCloseTo(0.25);
    expect(cyclePhase(1e9 + 1, 2)).toBeCloseTo(0.5);
    expect(cyclePhase(5, 0, 0.3)).toBeCloseTo(0.3);
    expect(cyclePhase(5, -1, 1.25)).toBeCloseTo(0.25);
    expect(cyclePhase(Number.NaN, 2)).toBe(0);
  });

  it('keeps the frame rate in 10..60', () => {
    expect(normalizeEffectFrameRate(30)).toBe(30);
    expect(normalizeEffectFrameRate(2)).toBe(10);
    expect(normalizeEffectFrameRate(240)).toBe(60);
    expect(normalizeEffectFrameRate('fast')).toBe(30);
    expect(normalizeEffectFrameRate(Number.NaN)).toBe(30);
  });

  it('wraps into [0, span)', () => {
    expect(wrap(5, 3)).toBe(2);
    expect(wrap(-1, 3)).toBe(2);
    expect(wrap(3, 3)).toBe(0);
  });
});

describe('scan patterns', () => {
  const base: ScanShape = { type: 'circle', radius: 100, width: 20, phase: 0.5, rings: 1, sweep: Math.PI / 2, heading: Math.PI / 2, bottom: 0, top: 100 };

  it('fades at the disk edge and is dark beyond it', () => {
    expect(scanEdge(0, 100)).toBe(1);
    expect(scanEdge(87, 100)).toBe(1);
    expect(scanEdge(95, 100)).toBeGreaterThan(0);
    expect(scanEdge(95, 100)).toBeLessThan(1);
    expect(scanEdge(100, 100)).toBe(0);
    for (const type of ['circle', 'radar', 'line', 'height'] as const) expect(scanValue({ ...base, type }, 120, 0, 0)).toBe(0);
  });

  it('band: bright at the front, fading behind it, dark ahead', () => {
    expect(band(0, 10)).toBe(1);
    expect(band(5, 10)).toBeCloseTo(0.25);
    expect(band(-0.1, 10)).toBe(0);
    expect(band(10.1, 10)).toBe(0);
  });

  it('circle: the ring front is at phase × radius, its band inside it', () => {
    const s = { ...base, type: 'circle' as const };
    expect(scanValue(s, 50, 0, 0)).toBeCloseTo(1 - 0.6 * 0.5);
    expect(scanValue(s, 40, 0, 0)).toBeGreaterThan(0);
    expect(scanValue(s, 55, 0, 0)).toBe(0);
    // Two rings: another front half a radius behind.
    expect(scanValue({ ...s, rings: 2, phase: 0.9 }, 40, 0, 0)).toBeGreaterThan(0.5);
  });

  it('radar: the beam points clockwise from north at phase × 360°, the trail behind it', () => {
    const s = { ...base, type: 'radar' as const, rings: 0, phase: 0.25 }; // beam to the east
    expect(scanValue(s, 50, 0, 0)).toBeCloseTo(1);
    expect(scanValue(s, 35, 35, 0)).toBeGreaterThan(0.2); // north-east: behind the beam, in the trail
    expect(scanValue(s, 35, -35, 0)).toBeCloseTo(0.06); // south-east: ahead of it, only the fill
    expect(scanValue({ ...s, rings: 2 }, 0, -50, 0)).toBeCloseTo(0.5); // a range ring at half the radius
  });

  it('line: the band travels along the heading', () => {
    const s = { ...base, type: 'line' as const, phase: 0.5 }; // front through the center, moving east
    expect(scanValue(s, -0.01, 30, 0)).toBeCloseTo(1, 2);
    expect(scanValue(s, -10, 0, 0)).toBeCloseTo(0.25);
    expect(scanValue(s, 10, 0, 0)).toBe(0);
  });

  it('height: the band rises from bottom to top', () => {
    const s = { ...base, type: 'height' as const, phase: 0.5 };
    expect(scanValue(s, 0, 0, 50)).toBeCloseTo(1);
    expect(scanValue(s, 0, 0, 40)).toBeCloseTo(0.25);
    expect(scanValue(s, 0, 0, 60)).toBe(0);
  });
});

describe('paths and arcs', () => {
  it('great circles keep their ends and cross the antimeridian', () => {
    expect(greatCircle(10, 20, 30, 40, 0)).toEqual([expect.closeTo(10), expect.closeTo(20)]);
    expect(greatCircle(10, 20, 30, 40, 1)).toEqual([expect.closeTo(30), expect.closeTo(40)]);
    const [lon] = greatCircle(179, 0, -179, 0, 0.5);
    expect(Math.abs(lon)).toBeCloseTo(180);
    expect(surfaceDistance(0, 0, 1, 0)).toBeCloseTo(111_195, -1);
  });

  it('densifies paths to the step, keeping the vertices', () => {
    const p = densifyPath([116.39, 116.4, 116.4], [39.9, 39.9, 39.91], 50);
    const n = p.lon.length;
    expect(p.lon[0]).toBe(116.39);
    expect(p.lon[n - 1]).toBe(116.4);
    expect(p.lat[n - 1]).toBe(39.91);
    for (let i = 1; i < n; i++) {
      expect(p.along[i]).toBeGreaterThan(p.along[i - 1]);
      expect(p.along[i] - p.along[i - 1]).toBeLessThanOrEqual(50.01);
    }
    expect(p.along[n - 1]).toBeCloseTo(surfaceDistance(116.39, 39.9, 116.4, 39.9) + surfaceDistance(116.4, 39.9, 116.4, 39.91), 3);
    // Repeated vertices are skipped; the sample cap stretches the step.
    expect(densifyPath([0, 0, 1], [0, 0, 0], 1e6).lon.length).toBe(2);
    expect(densifyPath([0, 10], [0, 0], 1, 100).lon.length).toBeLessThanOrEqual(100);
  });

  it('arcs peak in the middle', () => {
    expect(arcLift(0, 100)).toBe(0);
    expect(arcLift(0.5, 100)).toBe(100);
    expect(arcLift(1, 100)).toBe(0);
  });
});

describe('vertex layouts', () => {
  it('walls: a bottom and a top vertex per sample, two triangles per step', () => {
    const w = wallArrays([0, 0, 0, 10, 0, 0, 20, 0, 0], [0, 0, 5, 10, 0, 5, 20, 0, 5], [0, 10, 20]);
    expect(w.position.length).toBe(18);
    expect(w.index.length).toBe(12);
    expect(Array.from(w.uv.slice(0, 8))).toEqual([0, 0, 0, 1, 10, 0, 10, 1]);
    expect(Array.from(w.position.slice(3, 6))).toEqual([0, 0, 5]);
  });

  it('strips: every vertex twice with its neighbors, lines of fewer than 2 vertices skipped', () => {
    const s = stripArrays([
      { points: [0, 0, 0, 1, 0, 0, 2, 0, 0], along: [0, 1, 2], color: [1, 0.5, 0], phase: 0.25 },
      { points: [5, 5, 5], along: [0], color: [1, 1, 1], phase: 0 },
    ]);
    expect(s.position.length).toBe(6 * 3);
    expect(Array.from(s.side)).toEqual([-1, 1, -1, 1, -1, 1]);
    expect(s.index.length).toBe(12);
    // The first vertex is its own previous one, the last its own next one.
    expect(Array.from(s.prev.slice(0, 3))).toEqual([0, 0, 0]);
    expect(Array.from(s.next.slice(15, 18))).toEqual([2, 0, 0]);
    expect(Array.from(s.next.slice(6, 9))).toEqual([2, 0, 0]);
    expect(Array.from(s.line.slice(6, 9))).toEqual([1, 2, 0.25]);
    expect(Array.from(s.color.slice(0, 3))).toEqual([1, 0.5, 0]);
  });

  it('comets enter at the start and leave with their trail past the end', () => {
    expect(cometHead(0, 0.3)).toBe(0);
    expect(cometHead(1, 0.3)).toBeCloseTo(1.3);
    expect(cometValue(0.5, 0.5, 0.3, 0.1)).toBeCloseTo(1);
    expect(cometValue(0.6, 0.5, 0.3, 0.1)).toBeCloseTo(0.1); // ahead of the head
    expect(cometValue(0.35, 0.5, 0.3, 0)).toBeCloseTo(Math.pow(0.5, 1.5));
    const phases = Array.from({ length: 20 }, (_, i) => linePhase(i));
    expect(phases.every((p) => p >= 0 && p < 1)).toBe(true);
    expect(new Set(phases.map((p) => p.toFixed(3))).size).toBe(20);
  });
});

describe('LUT presets', () => {
  it('builds RGBA tables, red fastest', () => {
    const data = lutPresetData('mono', 4);
    expect(data.length).toBe(4 ** 3 * 4);
    // (r, g, b) = (1, 0, 0) is texel 3: gray of its luminance.
    const v = data[3 * 4];
    expect(data[3 * 4 + 1]).toBe(v);
    expect(data[3 * 4 + 3]).toBe(255);
    expect(lutPresetData('tech').length).toBe(LUT_SIZE ** 3 * 4);
  });

  it('maps black to dark and white to bright', () => {
    for (const preset of ['tech', 'night', 'mono'] as const) {
      const black = lutPresetColor(preset, 0, 0, 0);
      const white = lutPresetColor(preset, 1, 1, 1);
      expect(Math.max(...black)).toBeLessThan(0.15);
      expect(Math.max(...white)).toBeGreaterThan(0.9);
    }
    const [r, g, b] = lutPresetColor('night', 0.5, 0.5, 0.5);
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
  });
});

// ---------------------------------------------------------------------------------------------
// The kit, on a stand-in viewer (the parts of the public API it uses).

interface FakeViewer {
  viewer: GeoViewer;
  effects: PostEffect[];
  extensions: ViewerExtension[];
  shown: { value: boolean };
  /** Height `surfaceHeight` answers, meters. */
  ground: { value: number };
  /** `surfaceHeight` calls so far. */
  queries: () => number;
  renders: () => number;
}

function fakeViewer(): FakeViewer {
  const effects: PostEffect[] = [];
  const extensions: ViewerExtension[] = [];
  const bound = new Map<object, { options: unknown; onChange?: () => void }>();
  const shown = { value: true };
  const ground = { value: 50 };
  let renders = 0;
  let queries = 0;
  const viewer = {
    scene: new Scene(),
    ellipsoid: Ellipsoid.WGS84,
    renderer: { getPixelRatio: () => 2 },
    postProcessing: {
      add: (e: PostEffect) => effects.push(e),
      remove: (e: PostEffect) => effects.splice(effects.indexOf(e), 1),
    },
    addExtension: (e: ViewerExtension) => extensions.push(e),
    removeExtension: (e: ViewerExtension) => {
      const i = extensions.indexOf(e);
      if (i >= 0) extensions.splice(i, 1);
    },
    requestRender: () => renders++,
    surfaceHeight: () => {
      queries++;
      return { height: ground.value, reliable: true, source: 'terrain' };
    },
    indoor: {
      bindings: {
        bind: (content: object, options: unknown, hooks: { onChange?: () => void }) => bound.set(content, { options, onChange: hooks.onChange }),
        unbind: (content: object) => bound.delete(content),
        get: (content: object) => {
          const b = bound.get(content);
          return b ? { options: b.options, shown: shown.value } : null;
        },
      },
    },
  };
  return { viewer: viewer as unknown as GeoViewer, effects, extensions, shown, ground, queries: () => queries, renders: () => renders };
}

describe('effect kit', () => {
  it('is one per viewer and plugs in through the public interfaces', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    expect(effectKit(f.viewer)).toBe(kit);
    expect(f.extensions.length).toBe(1);
    expect(f.effects.map((e) => e.name).sort()).toEqual(['tv-effects-bloom', 'tv-effects-lut', 'tv-effects-scans']);
    expect(f.effects.every((e) => !e.active)).toBe(true);
    expect(f.viewer.scene.children).toContain(kit.root);
    kit.dispose();
    expect(f.extensions.length).toBe(0);
    expect(f.effects.length).toBe(0);
    expect(f.viewer.scene.children).not.toContain(kit.root);
    expect(effectKit(f.viewer)).not.toBe(kit);
  });

  it('asks for its frame rate only while a shown layer animates and it is not paused', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const ext = f.extensions[0];
    const still = kit.addScan({ type: 'circle', center: [116.39, 39.9], radius: 200, period: 0 });
    ext.update!(0.016);
    expect(ext.frameRate).toBe(0);
    const ring = kit.addScan({ type: 'circle', center: [116.39, 39.9], radius: 200 });
    ext.update!(0.016);
    expect(ext.frameRate).toBe(30);
    kit.frameRate = 24;
    expect(ext.frameRate).toBe(24);
    kit.paused = true;
    expect(ext.frameRate).toBe(0);
    const t = kit.time;
    ext.update!(0.5);
    expect(kit.time).toBe(t);
    kit.paused = false;
    ext.update!(0.5);
    expect(kit.time).toBeCloseTo(t + 0.5);
    ring.visible = false;
    ext.update!(0.016);
    expect(ext.frameRate).toBe(0);
    expect(kit.layers).toEqual([still, ring]);
    ring.dispose();
    expect(kit.layers).toEqual([still]);
    kit.clear();
    expect(kit.layers.length).toBe(0);
  });

  it('lets a quiet view become still: no change reported once nothing moves', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const ext = f.extensions[0];
    kit.addWall({ positions: [[116.39, 39.9], [116.391, 39.9]] });
    kit.addFlowLines({ lines: [{ positions: [[116.39, 39.9], [116.392, 39.9]] }] });
    kit.addScan({ type: 'circle', center: [116.39, 39.9], radius: 200 });
    expect(ext.update!(0.016)).toBe(true); // built: one redraw
    kit.paused = true;
    ext.update!(0.016);
    const before = f.renders();
    // Ten seconds of quiet frames (ground sampled again every 2 s, unchanged): nothing to redraw.
    for (let i = 0; i < 100; i++) expect(ext.update!(0.1)).toBe(false);
    expect(ext.frameRate).toBe(0);
    expect(f.renders()).toBe(before);
  });

  it('draws shown scans in its pass, at most 16', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const pass = f.effects.find((e) => e.name === 'tv-effects-scans')!;
    for (let i = 0; i < 20; i++) kit.addScan({ type: 'radar', center: [116.39, 39.9], radius: 100 + i });
    f.extensions[0].update!(0.016);
    expect(pass.active).toBe(true);
    expect((pass as unknown as { scans: unknown[] }).scans.length).toBe(16);
    kit.clear();
    f.extensions[0].update!(0.016);
    expect(pass.active).toBe(false);
  });

  it('writes the view → scan frame in float64 (no ECEF magnitudes reach the shader)', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const scan: ScanLayer = kit.addScan({ type: 'circle', center: [116.39, 39.9, 20], radius: 300, period: 4, phase: 0.25 });
    // A camera 100 m above the center (+80 m above its height), looking down along −up.
    const camera = new PerspectiveCamera();
    const e = Ellipsoid.WGS84;
    const D = Math.PI / 180;
    const eye = e.cartographicToCartesian(116.39 * D, 39.9 * D, 120, new Vector3());
    e.eastNorthUpToFixedFrame(eye, camera.matrixWorld);
    const out = Array.from({ length: 6 }, () => new Vector4());
    scan.write(out, 0, camera, 0, camera.matrixWorld.clone());
    // The view origin in the scan's frame: 100 m straight up.
    expect(out[0].w).toBeCloseTo(0, 3);
    expect(out[1].w).toBeCloseTo(0, 3);
    expect(out[2].w).toBeCloseTo(100, 3);
    // (circle, radius, width = 12% of the radius, phase at time 0 = offset)
    expect(out[3].toArray()).toEqual([0, 300, 36, 0.25]);
  });

  it('stands lines and walls on the ground and binds layers to levels', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const wall = kit.addWall({ positions: [[116.39, 39.9], [116.391, 39.9]], height: 25 });
    const fly = kit.addFlyLines({ lines: [{ from: [116.39, 39.9], to: [116.5, 40] }], level: { entity: 'floor-2' } });
    const flow = kit.addFlowLines({ lines: [{ positions: [[116.39, 39.9], [116.392, 39.9]] }] });
    f.extensions[0].update!(0.016);
    expect(wall.mesh.visible).toBe(true);
    expect(flow.mesh.visible).toBe(true);
    expect(fly.level).toEqual({ entity: 'floor-2' });
    expect(fly.mesh.visible).toBe(true);
    // The wall's foot is at the ground (50 m): its mesh origin, the first bottom vertex.
    const origin = wall.mesh.position.clone();
    const h = Ellipsoid.WGS84.cartesianToCartographic(origin)!.height;
    expect(h).toBeCloseTo(50, 3);
    f.shown.value = false;
    f.extensions[0].update!(0.016);
    expect(fly.mesh.visible).toBe(false);
    fly.setLevel(null);
    f.extensions[0].update!(0.016);
    expect(fly.mesh.visible).toBe(true);
    kit.dispose();
    expect(kit.root.children.length).toBe(0);
  });

  it('rejects bad options with option-invalid', () => {
    const kit = effectKit(fakeViewer().viewer);
    const code = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e instanceof TerraViewError ? e.code : 'other';
      }
      return 'none';
    };
    expect(code(() => kit.addScan({ type: 'spiral' as never, center: [0, 0], radius: 10 }))).toBe('option-invalid');
    expect(code(() => kit.addScan({ type: 'circle', center: [0, 95], radius: 10 }))).toBe('option-invalid');
    expect(code(() => kit.addScan({ type: 'circle', center: [0, 0], radius: -1 }))).toBe('option-invalid');
    expect(code(() => kit.addWall({ positions: [[0, 0]] }))).toBe('option-invalid');
    expect(code(() => kit.addFlowLines({ lines: [{ positions: [[0, 0]] }] }))).toBe('option-invalid');
    expect(code(() => kit.addFlyLines({ lines: [{ from: [0, 0], to: [0, 95] }] }))).toBe('option-invalid');
    expect(code(() => kit.lut.set({ table: 'sepia' as never }))).toBe('option-invalid');
    expect(code(() => kit.bloom.set({ strength: -1 }))).toBe('option-invalid');
    expect(kit.layers.length).toBe(0);
    // Nothing half-built is left in the scene.
    expect(kit.root.children.length).toBe(0);
  });

  it('gives a scan whose type changes the new type\'s defaults for what was never set', () => {
    const kit = effectKit(fakeViewer().viewer);
    const radar = kit.addScan({ type: 'radar', center: [116.39, 39.9], radius: 300 });
    expect(radar.options).toMatchObject({ period: 4, rings: 4 });
    radar.set({ type: 'circle' });
    expect(radar.options).toMatchObject({ type: 'circle', period: 3, rings: 1 });
    const given = kit.addScan({ type: 'radar', center: [116.39, 39.9], radius: 300, rings: 2, period: 6 });
    given.set({ type: 'circle' });
    expect(given.options).toMatchObject({ period: 6, rings: 2 });
    given.set({ period: undefined });
    expect(given.options.period).toBe(3);
  });

  it('rebuilds walls and lines on a new geometry and frees the old one', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const ext = f.extensions[0];
    const wall = kit.addWall({ positions: [[116.39, 39.9], [116.391, 39.9]] });
    const flow = kit.addFlowLines({ lines: [{ positions: [[116.39, 39.9], [116.392, 39.9]] }] });
    ext.update!(0.016);
    const freed: string[] = [];
    const oldWall = wall.mesh.geometry;
    const oldFlow = flow.mesh.geometry;
    oldWall.addEventListener('dispose', () => freed.push('wall'));
    oldFlow.addEventListener('dispose', () => freed.push('flow'));
    // Finer terrain loads: the ground moves by 5 m, seen at the next sampling (every 2 s).
    f.ground.value = 55;
    expect(ext.update!(2.1)).toBe(true);
    expect(freed.sort()).toEqual(['flow', 'wall']);
    expect(wall.mesh.geometry).not.toBe(oldWall);
    expect(flow.mesh.geometry).not.toBe(oldFlow);
    expect(Ellipsoid.WGS84.cartesianToCartographic(wall.mesh.position)!.height).toBeCloseTo(55, 3);
  });

  it('recolors lines without sampling the ground again', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const ext = f.extensions[0];
    const flow = kit.addFlowLines({ lines: [{ positions: [[116.39, 39.9], [116.392, 39.9]] }], color: '#ffffff' });
    ext.update!(0.016);
    const queries = f.queries();
    flow.set({ color: '#ff0000' });
    ext.update!(0.016);
    expect(f.queries()).toBe(queries);
    const color = flow.mesh.geometry.getAttribute('color');
    expect([color.getX(0), color.getY(0), color.getZ(0)]).toEqual([1, 0, 0]);
  });

  it('follows the shifted view of still supersampling in the scan pass', () => {
    const f = fakeViewer();
    const kit = effectKit(f.viewer);
    const pass = f.effects.find((e) => e.name === 'tv-effects-scans')!;
    kit.addScan({ type: 'circle', center: [116.39, 39.9], radius: 300 });
    f.extensions[0].update!(0.016);
    const camera = new PerspectiveCamera(50, 2, 1, 1000);
    camera.setViewOffset(200, 100, 0.25, -0.5, 200, 100);
    const p = camera.projectionMatrix.elements;
    expect(p[8]).not.toBe(0);
    pass.prepare!({ renderer: {}, camera, width: 200, height: 100 } as never);
    const shift = (pass as unknown as { shift: { value: { x: number; y: number } } }).shift.value;
    expect([shift.x, shift.y]).toEqual([p[8], p[9]]);
  });
});
