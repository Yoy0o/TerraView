/**
 * Rules of the `terra-viewer/effects` kit that need no GPU: frame rates and animation phases,
 * the scan patterns (a CPU reference of what the scan pass draws), great-circle arcs and path
 * densification, and the vertex layout of wall ribbons and screen-space line strips.
 *
 * No three.js and no SDK imports (unit tested in tests/effects.test.ts). Angles in degrees at the
 * API, radians inside; distances in meters.
 */

/** A position: [longitude°, latitude°] (on the ground) or [longitude°, latitude°, height m above the WGS84 ellipsoid]. */
export type GeoPoint = readonly [number, number] | readonly [number, number, number];

/** Frames per second the kit asks for while something animates (`EffectKit.frameRate`). */
export const DEFAULT_EFFECT_FRAME_RATE = 30;
export const MIN_EFFECT_FRAME_RATE = 10;
export const MAX_EFFECT_FRAME_RATE = 60;

/** Scans drawn at once (the scan pass loops over a fixed-size uniform array). */
export const MAX_SCANS = 16;

/** Mean Earth radius (meters), for path lengths and densification (not for positions). */
const EARTH_RADIUS = 6_371_008.8;
const DEG = Math.PI / 180;

/** The kit's frame rate for a requested value: 10–60, anything invalid the default. */
export function normalizeEffectFrameRate(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_EFFECT_FRAME_RATE;
  return Math.min(MAX_EFFECT_FRAME_RATE, Math.max(MIN_EFFECT_FRAME_RATE, value));
}

/**
 * Position in an animation cycle, 0..1: `time / period + offset`, wrapped. A period of 0 (or
 * negative, or not finite) holds the animation at `offset`. Computed in float64 on the CPU, so
 * the shaders never see a large time value.
 */
export function cyclePhase(time: number, period: number, offset = 0): number {
  const x = period > 0 && Number.isFinite(period) ? time / period + offset : offset;
  const f = x - Math.floor(x);
  return Number.isFinite(f) ? f : 0;
}

/** `value` wrapped into [0, span) (span > 0). */
export function wrap(value: number, span: number): number {
  const f = value - Math.floor(value / span) * span;
  return f >= span ? 0 : f;
}

// ---------------------------------------------------------------------------------------------
// Scans

export const SCAN_TYPES = ['circle', 'radar', 'line', 'height'] as const;
/**
 * - `circle`: rings expanding from the center to `radius` (diffusion / ripple).
 * - `radar`: a beam sweeping round the center, with range rings.
 * - `line`: a band crossing the disk in the direction `heading`.
 * - `height`: a horizontal band rising through `range` (scans up the buildings).
 */
export type ScanType = (typeof SCAN_TYPES)[number];

/** Numbers of one scan as the pass uses them (meters, radians, 0..1). */
export interface ScanShape {
  type: ScanType;
  radius: number;
  /** Width of the bright band behind the front, meters (circle, line, height). */
  width: number;
  /** Current animation phase 0..1 (`cyclePhase`). */
  phase: number;
  /** circle: rings at once (≥ 1); radar: range rings drawn (≥ 0). */
  rings: number;
  /** radar: angle of the fading trail behind the beam, radians. */
  sweep: number;
  /** line: direction of travel, radians clockwise from north. */
  heading: number;
  /** height: band travels from `bottom` to `top`, meters above the center. */
  bottom: number;
  top: number;
}

/** Share of the radius over which a scan fades out at its edge. */
export const SCAN_EDGE = 0.12;
/** Brightness of the radar's disk and range rings (the beam is 1). */
export const RADAR_FILL = 0.06;
export const RADAR_RING = 0.5;
/** Range ring width as a share of the radius. */
export const RADAR_RING_WIDTH = 0.006;

/** Bright band behind a front: 1 at the front, fading to 0 at `width` behind it (`d` = distance behind the front). */
export function band(d: number, width: number): number {
  if (d < 0 || d > width || !(width > 0)) return 0;
  const k = 1 - d / width;
  return k * k;
}

/** Fade at the edge of the disk (1 inside, 0 at and beyond the radius). */
export function scanEdge(r: number, radius: number): number {
  if (r >= radius) return 0;
  const start = radius * (1 - SCAN_EDGE);
  if (r <= start) return 1;
  const t = (r - start) / (radius - start);
  return 1 - t * t * (3 - 2 * t);
}

/**
 * Brightness (0..~1.5) a scan adds at a point of its local east-north-up frame (meters from the
 * center: x east, y north, z up). The reference for the scan pass's shader.
 */
export function scanValue(s: ScanShape, x: number, y: number, z: number): number {
  const r = Math.hypot(x, y);
  const edge = scanEdge(r, s.radius);
  if (edge <= 0) return 0;
  switch (s.type) {
    case 'circle': {
      // Fronts at (phase + k / n) × radius: the nearest front at or beyond r is `d` ahead.
      const n = Math.max(1, Math.round(s.rings));
      const spacing = s.radius / n;
      const d = wrap(s.phase * s.radius - r, spacing);
      return band(d, Math.min(s.width, spacing)) * (1 - 0.6 * (r / s.radius)) * edge;
    }
    case 'radar': {
      const angle = Math.atan2(x, y); // clockwise from north
      const d = wrap(s.phase * 2 * Math.PI - angle, 2 * Math.PI);
      const beam = s.sweep > 0 && d <= s.sweep ? Math.pow(1 - d / s.sweep, 2) : 0;
      let rings = 0;
      const n = Math.max(0, Math.round(s.rings));
      if (n > 0) {
        const spacing = s.radius / n;
        const off = Math.abs(wrap(r + spacing / 2, spacing) - spacing / 2);
        rings = off < s.radius * RADAR_RING_WIDTH ? RADAR_RING : 0;
      }
      return Math.max(beam, rings, RADAR_FILL) * edge;
    }
    case 'line': {
      const s0 = x * Math.sin(s.heading) + y * Math.cos(s.heading);
      const front = -s.radius + s.phase * 2 * s.radius;
      return band(front - s0, s.width) * edge;
    }
    case 'height': {
      const front = s.bottom + s.phase * (s.top - s.bottom);
      return band(front - z, s.width) * edge;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Paths and arcs

/** Great-circle distance between two positions (degrees), meters on a mean-radius sphere. */
export function surfaceDistance(lon0: number, lat0: number, lon1: number, lat1: number): number {
  const p0 = lat0 * DEG;
  const p1 = lat1 * DEG;
  const dp = p1 - p0;
  const dl = (lon1 - lon0) * DEG;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p0) * Math.cos(p1) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Point at `t` (0..1) on the great circle from one position to another (degrees in and out).
 * Interpolates the unit vectors, so it also works across the antimeridian and near the poles.
 */
export function greatCircle(lon0: number, lat0: number, lon1: number, lat1: number, t: number): [number, number] {
  const a = unit(lon0, lat0);
  const b = unit(lon1, lat1);
  const dot = Math.min(1, Math.max(-1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const omega = Math.acos(dot);
  let ka: number;
  let kb: number;
  if (omega < 1e-9) {
    ka = 1 - t;
    kb = t;
  } else {
    const s = Math.sin(omega);
    ka = Math.sin((1 - t) * omega) / s;
    kb = Math.sin(t * omega) / s;
  }
  const x = a[0] * ka + b[0] * kb;
  const y = a[1] * ka + b[1] * kb;
  const z = a[2] * ka + b[2] * kb;
  const len = Math.hypot(x, y, z) || 1;
  return [Math.atan2(y, x) / DEG, Math.asin(Math.min(1, Math.max(-1, z / len))) / DEG];
}

function unit(lon: number, lat: number): [number, number, number] {
  const cl = Math.cos(lat * DEG);
  return [cl * Math.cos(lon * DEG), cl * Math.sin(lon * DEG), Math.sin(lat * DEG)];
}

/** Lift of an arc above the straight line between its ends at `t`: a parabola with `peak` in the middle. */
export function arcLift(t: number, peak: number): number {
  return 4 * peak * t * (1 - t);
}

/** A path sampled for drawing: positions in degrees, the ground distance from the start (meters). */
export interface PathSamples {
  lon: number[];
  lat: number[];
  /** Index of the input vertex each sample interpolates from (its height comes from there). */
  from: number[];
  /** 0..1 between input vertex `from` and the next one. */
  t: number[];
  along: number[];
}

/**
 * Samples a path so that no step is longer than `maxStep` meters (great circles between the
 * vertices; long lines then follow the curvature and the terrain), at most `maxSamples` samples
 * (steps grow instead). Repeated vertices are dropped.
 */
export function densifyPath(lons: readonly number[], lats: readonly number[], maxStep: number, maxSamples = 4096): PathSamples {
  const out: PathSamples = { lon: [], lat: [], from: [], t: [], along: [] };
  const n = Math.min(lons.length, lats.length);
  if (n === 0) return out;
  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < n; i++) {
    const d = surfaceDistance(lons[i], lats[i], lons[i + 1], lats[i + 1]);
    lengths.push(d);
    total += d;
  }
  const step = Math.max(maxStep, total / Math.max(1, maxSamples - n));
  let along = 0;
  const push = (lon: number, lat: number, from: number, t: number, a: number) => {
    out.lon.push(lon);
    out.lat.push(lat);
    out.from.push(from);
    out.t.push(t);
    out.along.push(a);
  };
  push(lons[0], lats[0], 0, 0, 0);
  for (let i = 0; i + 1 < n; i++) {
    const d = lengths[i];
    if (d < 1e-6) continue;
    const parts = Math.max(1, Math.ceil(d / step));
    for (let k = 1; k <= parts; k++) {
      const t = k / parts;
      const [lon, lat] = k === parts ? [lons[i + 1], lats[i + 1]] : greatCircle(lons[i], lats[i], lons[i + 1], lats[i + 1], t);
      push(lon, lat, i, t, along + d * t);
    }
    along += d;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Vertex layouts

/** Vertex data of a ribbon or strip, ready for `BufferAttribute`s. */
export interface MeshArrays {
  /** xyz per vertex, relative to the mesh origin. */
  position: Float32Array;
  index: Uint32Array;
}

/**
 * A vertical wall along a path: for every sample a bottom and a top vertex. `bottom` / `top`
 * are xyz per sample relative to the mesh origin; `along` the distance from the start (meters).
 * uv = (meters along the path, 0 at the bottom .. 1 at the top).
 */
export function wallArrays(bottom: ArrayLike<number>, top: ArrayLike<number>, along: ArrayLike<number>): MeshArrays & { uv: Float32Array } {
  const n = along.length;
  const position = new Float32Array(n * 6);
  const uv = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      position[i * 6 + k] = bottom[i * 3 + k];
      position[i * 6 + 3 + k] = top[i * 3 + k];
    }
    uv[i * 4] = along[i];
    uv[i * 4 + 1] = 0;
    uv[i * 4 + 2] = along[i];
    uv[i * 4 + 3] = 1;
  }
  const quads = Math.max(0, n - 1);
  const index = new Uint32Array(quads * 6);
  for (let i = 0; i < quads; i++) {
    const a = i * 2;
    index.set([a, a + 2, a + 1, a + 1, a + 2, a + 3], i * 6);
  }
  return { position, uv, index };
}

/** One line of a strip batch: xyz per vertex relative to the mesh origin, and the distance of each vertex from the start (meters). */
export interface StripLine {
  points: ArrayLike<number>;
  along: ArrayLike<number>;
  /** Linear RGB of the line. */
  color: readonly [number, number, number];
  /** 0..1, shifts the line's animation (lines of one layer do not move in step). */
  phase: number;
}

/**
 * Screen-space line strips of many lines in one geometry: every vertex twice (side −1 and +1),
 * with its neighbors (`prev`, `next`; the vertex itself at the ends) for the vertex shader to
 * extrude the strip to a width in pixels. Per vertex also: distance along the line, the line's
 * length, phase and color. Lines with fewer than 2 vertices are skipped.
 */
export function stripArrays(lines: readonly StripLine[]): MeshArrays & {
  prev: Float32Array;
  next: Float32Array;
  side: Float32Array;
  /** (distance along, line length, phase) per vertex. */
  line: Float32Array;
  color: Float32Array;
} {
  let vertices = 0;
  let segments = 0;
  for (const l of lines) {
    const n = l.along.length;
    if (n < 2) continue;
    vertices += n * 2;
    segments += n - 1;
  }
  const position = new Float32Array(vertices * 3);
  const prev = new Float32Array(vertices * 3);
  const next = new Float32Array(vertices * 3);
  const side = new Float32Array(vertices);
  const line = new Float32Array(vertices * 3);
  const color = new Float32Array(vertices * 3);
  const index = new Uint32Array(segments * 6);
  let v = 0;
  let s = 0;
  for (const l of lines) {
    const n = l.along.length;
    if (n < 2) continue;
    const length = l.along[n - 1];
    for (let i = 0; i < n; i++) {
      const ip = Math.max(0, i - 1);
      const inx = Math.min(n - 1, i + 1);
      for (const sd of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          position[v * 3 + k] = l.points[i * 3 + k];
          prev[v * 3 + k] = l.points[ip * 3 + k];
          next[v * 3 + k] = l.points[inx * 3 + k];
          color[v * 3 + k] = l.color[k];
        }
        side[v] = sd;
        line[v * 3] = l.along[i];
        line[v * 3 + 1] = length;
        line[v * 3 + 2] = l.phase;
        v++;
      }
      if (i + 1 < n) {
        const a = v - 2;
        index.set([a, a + 2, a + 1, a + 1, a + 2, a + 3], s * 6);
        s++;
      }
    }
  }
  return { position, prev, next, side, line, color, index };
}

/** Brightness along a fly line at share `t` of its length (CPU reference of the line shader): a comet whose head is at `head` (0..1 + trail). */
export function cometValue(t: number, head: number, trail: number, base: number): number {
  const d = head - t;
  const comet = trail > 0 && d >= 0 && d <= trail ? Math.pow(1 - d / trail, 1.5) : 0;
  return base + comet * (1 - base);
}

/** Head position of a fly line's comet for a cycle phase: it enters at 0 and leaves with its whole trail past the end. */
export function cometHead(phase: number, trail: number): number {
  return phase * (1 + trail);
}

/** A stable pseudo-random phase 0..1 for the i-th line of a layer (lines do not start in step). */
export function linePhase(i: number): number {
  const x = Math.sin((i + 1) * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

// ---------------------------------------------------------------------------------------------
// Color look-up tables

export const LUT_PRESETS = ['tech', 'night', 'mono'] as const;
/**
 * Built-in looks of `EffectKit.lut`, applied to the display (sRGB) picture:
 * - `tech`: dark navy to cyan by brightness, a little of the original color kept (dashboards).
 * - `night`: green night-vision.
 * - `mono`: black and white with a touch more contrast.
 */
export type LutPreset = (typeof LUT_PRESETS)[number];

/** Edge length of the generated preset tables (32³ RGBA8: 128 KiB). */
export const LUT_SIZE = 32;

const TECH_STOPS: readonly (readonly [number, number, number, number])[] = [
  [0, 0.01, 0.03, 0.09],
  [0.45, 0.04, 0.32, 0.66],
  [0.8, 0.42, 0.84, 1],
  [1, 0.92, 0.98, 1],
];

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** Output color of a preset for a display-space input color (all 0..1). */
export function lutPresetColor(preset: LutPreset, r: number, g: number, b: number): [number, number, number] {
  const l = luma(r, g, b);
  switch (preset) {
    case 'tech': {
      let i = 0;
      while (i < TECH_STOPS.length - 2 && l > TECH_STOPS[i + 1][0]) i++;
      const [l0, r0, g0, b0] = TECH_STOPS[i];
      const [l1, r1, g1, b1] = TECH_STOPS[i + 1];
      const t = clamp01((l - l0) / (l1 - l0));
      const keep = 0.2;
      return [
        clamp01(keep * r + (1 - keep) * (r0 + (r1 - r0) * t)),
        clamp01(keep * g + (1 - keep) * (g0 + (g1 - g0) * t)),
        clamp01(keep * b + (1 - keep) * (b0 + (b1 - b0) * t)),
      ];
    }
    case 'night': {
      const v = clamp01(Math.pow(clamp01(l * 1.3), 0.8));
      return [0.12 * v, v, 0.18 * v];
    }
    case 'mono': {
      const v = clamp01((l - 0.5) * 1.15 + 0.5);
      return [v, v, v];
    }
  }
}

/** RGBA8 data of a preset's table (`size`³ texels, red fastest), for a 3D texture. */
export function lutPresetData(preset: LutPreset, size = LUT_SIZE): Uint8Array {
  const data = new Uint8Array(size * size * size * 4);
  let o = 0;
  for (let bi = 0; bi < size; bi++) {
    for (let gi = 0; gi < size; gi++) {
      for (let ri = 0; ri < size; ri++) {
        const c = lutPresetColor(preset, ri / (size - 1), gi / (size - 1), bi / (size - 1));
        data[o++] = Math.round(c[0] * 255);
        data[o++] = Math.round(c[1] * 255);
        data[o++] = Math.round(c[2] * 255);
        data[o++] = 255;
      }
    }
  }
  return data;
}
