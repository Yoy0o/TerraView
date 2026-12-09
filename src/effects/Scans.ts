/**
 * Scans (`EffectKit.addScan`): expanding rings, a radar beam, a sweeping band, a rising band,
 * painted on whatever surface is at each pixel (terrain, 3D Tiles, buildings, devices).
 *
 * One linear-stage post effect draws every shown scan of a kit (`ScanPass`): each pixel's view
 * position comes from the scene depth, and a per-scan matrix (`viewToLocal` = the scan's
 * east-north-up frame⁻¹ × camera.matrixWorld, multiplied in float64 on the CPU) takes it to the
 * scan's frame, so no ECEF coordinate reaches the GPU (same as the local scene's dimming). The
 * pattern of each type is `scanValue` in effectMath.ts; animation phases are computed on the CPU.
 * Scene materials are untouched; the scans add light before tone mapping, so a bright scan blooms
 * with the kit's bloom.
 *
 * Limits: Gaussian splats write no depth, so a scan shows on the surface behind them; transparent
 * surfaces (glass) show the scan of what is behind them.
 */
import { Color, Matrix4, Vector2, Vector3, Vector4, type ColorRepresentation, type PerspectiveCamera } from 'three';
import { abs, atan, clamp, dot, float, floor, Fn, If, int, length, Loop, max, min, perspectiveDepthToViewZ, screenUV, select, smoothstep, step, uniform, uniformArray, vec2, vec3, vec4 } from 'three/tsl';
import type { PostEffect, PostFrame, PostInputs } from 'terra-viewer';
import { cyclePhase, MAX_SCANS, RADAR_FILL, RADAR_RING, RADAR_RING_WIDTH, SCAN_EDGE, SCAN_TYPES, type GeoPoint, type ScanType } from './effectMath';
import { EffectLayer, readPoint, type EffectHost, type EffectLayerOptions } from './EffectLayer';
import { nonNegative, optionError, positive } from './errors';
import type { TSLNode } from './tsl';

const DEG = Math.PI / 180;

/** Options of `EffectKit.addScan` (and `ScanLayer.set`). */
export interface ScanOptions extends EffectLayerOptions {
  type: ScanType;
  /** Center: [longitude°, latitude°] on the ground, or with a height (meters above the WGS84 ellipsoid). */
  center: GeoPoint;
  /** Radius, meters. */
  radius: number;
  /** Default `#38d6ff`. */
  color?: ColorRepresentation;
  /** Brightness multiplier (light added before tone mapping; above about 1 it blooms with `EffectKit.bloom`). Default 2. */
  intensity?: number;
  /** Seconds per cycle (ring from center to edge, beam turn, band crossing). 0: still, held at `phase`. Default 3 (radar 4). */
  period?: number;
  /** Phase offset 0..1 (scans with the same period do not move in step; the still position with period 0). Default 0. */
  phase?: number;
  /** Width of the bright band behind the front, meters. Default: radius × 0.12 (circle), × 0.2 (line); for `height`, a sixth of the range. */
  width?: number;
  /** circle: rings at once, 1–4 (default 1). radar: range rings, 0–8 (default 4). */
  rings?: number;
  /** radar: angle of the fading trail behind the beam, degrees (default 70). */
  sweep?: number;
  /** line: direction the band travels, degrees clockwise from north (default 90, eastward). */
  heading?: number;
  /** height: the band rises from `range[0]` to `range[1]`, meters above the center (default [0, 120]). */
  range?: readonly [number, number];
}

type ResolvedScan = Required<Omit<ScanOptions, keyof EffectLayerOptions | 'width'>> & { width: number | null };
/** What the host gave (merged over `set` calls), without the options every layer handles itself. */
type ScanInput = Omit<ScanOptions, keyof EffectLayerOptions>;

function scanInput(o: Partial<ScanOptions>): Partial<ScanInput> {
  const { name: _name, visible: _visible, level: _level, ...rest } = o;
  return rest;
}

const DEFAULT_COLOR = '#38d6ff';

function resolve(o: ScanInput): ResolvedScan {
  if (!SCAN_TYPES.includes(o.type)) throw optionError('ScanOptions.type', `one of ${SCAN_TYPES.join(', ')}`);
  readPoint(o.center, 'ScanOptions.center');
  positive(o.radius, 'ScanOptions.radius');
  const range = o.range ?? [0, 120];
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isFinite) || range[1] <= range[0]) {
    throw optionError('ScanOptions.range', '[bottom m, top m] with top > bottom');
  }
  const period = o.period ?? (o.type === 'radar' ? 4 : 3);
  nonNegative(period, 'ScanOptions.period');
  if (o.width !== undefined) positive(o.width, 'ScanOptions.width');
  return {
    type: o.type,
    center: o.center,
    radius: o.radius,
    color: o.color ?? DEFAULT_COLOR,
    intensity: nonNegative(o.intensity ?? 2, 'ScanOptions.intensity'),
    period,
    phase: Number.isFinite(o.phase) ? (o.phase as number) : 0,
    width: o.width ?? null,
    rings: Math.round(o.type === 'radar' ? Math.min(8, Math.max(0, o.rings ?? 4)) : Math.min(4, Math.max(1, o.rings ?? 1))),
    sweep: Math.min(360, Math.max(1, o.sweep ?? 70)),
    heading: Number.isFinite(o.heading) ? (o.heading as number) : 90,
    range: [range[0], range[1]],
  };
}

const _color = new Color();

/** A scan (`EffectKit.addScan`). Change it with `set`, remove it with `dispose()`. */
export class ScanLayer extends EffectLayer {
  readonly kind = 'scan' as const;
  /** The options as given: a new `type` takes its own defaults for what was never set (radar rings, period). */
  private input: ScanInput;
  private o: ResolvedScan;
  private readonly lonLat = new Float64Array(2);
  private readonly heights = new Float64Array(1);
  private readonly ground = new Float64Array([Number.NaN]);
  /** ECEF → the scan's east-north-up frame (float64). */
  private readonly worldToLocal = new Matrix4();
  private frameDirty = true;

  /** Created by `EffectKit.addScan`. */
  constructor(host: EffectHost, options: ScanOptions) {
    super(host, options);
    this.input = scanInput(options) as ScanInput;
    this.o = resolve(this.input);
    this.readCenter();
    if (options.level) this.setLevel(options.level);
  }

  /** The current options (normalized). */
  get options(): Readonly<ScanOptions> {
    return { ...this.o, width: this.o.width ?? undefined, name: this.name, visible: this.visible };
  }

  /**
   * Changes some options (the others keep their values; one set to `undefined` goes back to its
   * default). `type` can change too: options never given take the new type's defaults.
   */
  set(options: Partial<ScanOptions>): void {
    const input = { ...this.input, ...scanInput(options) } as ScanInput;
    const next = resolve(input);
    const moved = next.center !== this.o.center;
    this.input = input;
    this.o = next;
    if (options.name !== undefined) this.name = options.name;
    if (options.visible !== undefined) this.visible = options.visible;
    if (options.level !== undefined) this.setLevel(options.level);
    if (moved) this.readCenter();
    this.notify();
  }

  get animated(): boolean {
    return this.o.period > 0;
  }

  update(dt: number): void {
    const force = Number.isNaN(this.ground[0]) && Number.isNaN(this.heights[0]);
    if (this.sampleGround(dt, this.lonLat.subarray(0, 1), this.lonLat.subarray(1, 2), this.heights, this.ground, force)) {
      this.frameDirty = true;
      this.notify();
    }
  }

  private readCenter(): void {
    const [lon, lat, h] = readPoint(this.o.center, 'ScanOptions.center');
    this.lonLat[0] = lon;
    this.lonLat[1] = lat;
    this.heights[0] = h;
    this.ground[0] = Number.NaN;
    this.frameDirty = true;
  }

  /**
   * Writes the scan's 6 vec4 for the pass: rows of view → local (3), (type, radius, width, phase),
   * (linear color × intensity, rings), type parameters.
   */
  write(out: Vector4[], offset: number, camera: PerspectiveCamera, time: number, scratch: Matrix4): void {
    if (this.frameDirty) {
      const h = Number.isNaN(this.heights[0]) ? (Number.isNaN(this.ground[0]) ? 0 : this.ground[0]) : this.heights[0];
      const viewer = this.host.viewer;
      const origin = viewer.ellipsoid.cartographicToCartesian(this.lonLat[0] * DEG, this.lonLat[1] * DEG, h, new Vector3());
      viewer.ellipsoid.eastNorthUpToFixedFrame(origin, this.worldToLocal).invert();
      this.frameDirty = false;
    }
    const m = scratch.multiplyMatrices(this.worldToLocal, camera.matrixWorld).elements;
    for (let r = 0; r < 3; r++) out[offset + r].set(m[r], m[r + 4], m[r + 8], m[r + 12]);
    const o = this.o;
    const span = o.range[1] - o.range[0];
    const width = o.width ?? (o.type === 'height' ? span / 6 : o.type === 'circle' ? o.radius * 0.12 : o.radius * 0.2);
    out[offset + 3].set(SCAN_TYPES.indexOf(o.type), o.radius, width, cyclePhase(time, o.period, o.phase));
    _color.set(o.color).multiplyScalar(o.intensity);
    out[offset + 4].set(_color.r, _color.g, _color.b, o.rings);
    if (o.type === 'radar') out[offset + 5].set(o.sweep * DEG, 0, 0, 0);
    else if (o.type === 'line') out[offset + 5].set(Math.sin(o.heading * DEG), Math.cos(o.heading * DEG), 0, 0);
    else out[offset + 5].set(o.range[0], o.range[1], 0, 0);
  }

  protected free(): void {
    // Drawn by the kit's pass: nothing of its own.
  }
}

const VEC4_PER_SCAN = 6;

/** `x` wrapped into [0, span) (GLSL `mod`; WGSL `%` truncates, so it is spelled out). */
function wrapNode(x: TSLNode, span: TSLNode): TSLNode {
  return x.sub(floor(x.div(span)).mul(span));
}

/** Band behind a front (`band` in effectMath.ts): 1 at d = 0 fading to 0 at d = width, 0 for d < 0. */
function bandNode(d: TSLNode, width: TSLNode): TSLNode {
  const k: TSLNode = clamp(float(1).sub(d.div(max(width, 1e-6))), 0, 1);
  return k.mul(k).mul(step(0, d));
}

/** The post effect drawing every shown scan of a kit. */
export class ScanPass implements PostEffect {
  readonly name = 'tv-effects-scans';
  readonly stage = 'linear' as const;
  /** After the local scene's dimming (-100), before the volumetric clouds (-50) and glow (100). */
  readonly order = -75;
  readonly graphVersion = 0;
  private readonly slots = Array.from({ length: MAX_SCANS * VEC4_PER_SCAN }, () => new Vector4());
  private readonly data = uniformArray(this.slots, 'vec4');
  private readonly count = uniform(0, 'int');
  /** (near, far, 1 / P00, 1 / P11) of the camera. */
  private readonly lens = uniform(new Vector4(1, 2, 1, 1));
  /** (P20, P21): the projection's off-center terms, set while still supersampling shifts the view. */
  private readonly shift = uniform(new Vector2());
  private readonly reversed = uniform(1);
  private readonly scratch = new Matrix4();
  private scans: readonly ScanLayer[] = [];

  constructor(private readonly clock: () => number) {}

  /** The scans to draw this frame (shown ones, at most `MAX_SCANS`). */
  setScans(scans: readonly ScanLayer[]): void {
    this.scans = scans.slice(0, MAX_SCANS);
  }

  get active(): boolean {
    return this.scans.length > 0;
  }

  prepare(frame: PostFrame): void {
    const cam = frame.camera;
    const p = cam.projectionMatrix.elements;
    this.lens.value.set(cam.near, cam.far, 1 / p[0], 1 / p[5]);
    // Prepared inside the shifted view: the pattern moves with the samples and its edges come out smooth.
    this.shift.value.set(p[8], p[9]);
    this.reversed.value = (frame.renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer ? 1 : 0;
    const time = this.clock();
    this.scans.forEach((s, i) => s.write(this.slots, i * VEC4_PER_SCAN, cam, time, this.scratch));
    this.count.value = this.scans.length;
  }

  build(input: TSLNode, inputs: PostInputs): TSLNode {
    const data: TSLNode = this.data;
    const lens: TSLNode = this.lens;
    const shift: TSLNode = this.shift;
    return Fn(() => {
      const depth: TSLNode = inputs.sceneDepth.sample(screenUV).x;
      const sky: TSLNode = select(this.reversed.greaterThan(0.5), depth.lessThanEqual(0), depth.greaterThanEqual(1));
      const z: TSLNode = perspectiveDepthToViewZ(depth, lens.x, lens.y);
      // clip.x = P00·x + P20·z with w = −z, so x = (ndc.x + P20)·(−z) / P00 (same for y).
      const ndc: TSLNode = vec2(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2))).add(shift);
      const view: TSLNode = vec4(ndc.x.mul(z.negate()).mul(lens.z), ndc.y.mul(z.negate()).mul(lens.w), z, 1);
      const sum: TSLNode = vec3(0).toVar();
      Loop({ start: int(0), end: this.count }, ({ i }: { i: TSLNode }) => {
        const base: TSLNode = i.mul(VEC4_PER_SCAN);
        const lx: TSLNode = dot(data.element(base), view);
        const ly: TSLNode = dot(data.element(base.add(1)), view);
        const lz: TSLNode = dot(data.element(base.add(2)), view);
        const p0: TSLNode = data.element(base.add(3)); // type, radius, width, phase
        const p1: TSLNode = data.element(base.add(4)); // color × intensity, rings
        const p2: TSLNode = data.element(base.add(5)); // per type
        const radius: TSLNode = p0.y;
        const width: TSLNode = p0.z;
        const phase: TSLNode = p0.w;
        const r: TSLNode = length(vec2(lx, ly));
        const edge: TSLNode = float(1).sub(smoothstep(radius.mul(1 - SCAN_EDGE), radius, r));
        const value: TSLNode = float(0).toVar();
        If(p0.x.lessThan(0.5), () => {
          // circle
          const n: TSLNode = max(p1.w, 1);
          const spacing: TSLNode = radius.div(n);
          const d: TSLNode = wrapNode(phase.mul(radius).sub(r), spacing);
          value.assign(bandNode(d, min(width, spacing)).mul(float(1).sub(r.div(radius).mul(0.6))));
        })
          .ElseIf(p0.x.lessThan(1.5), () => {
            // radar: angle clockwise from north
            const angle: TSLNode = atan(lx, ly);
            const d: TSLNode = wrapNode(phase.mul(2 * Math.PI).sub(angle), float(2 * Math.PI));
            const beam: TSLNode = bandNode(d, p2.x);
            const spacing: TSLNode = radius.div(max(p1.w, 1));
            const off: TSLNode = abs(wrapNode(r.add(spacing.mul(0.5)), spacing).sub(spacing.mul(0.5)));
            const ring: TSLNode = select(p1.w.greaterThan(0.5), float(1).sub(step(radius.mul(RADAR_RING_WIDTH), off)).mul(RADAR_RING), float(0));
            value.assign(max(max(beam, ring), float(RADAR_FILL)));
          })
          .ElseIf(p0.x.lessThan(2.5), () => {
            // line: travels along (sin h, cos h)
            const s0: TSLNode = lx.mul(p2.x).add(ly.mul(p2.y));
            const front: TSLNode = radius.negate().add(phase.mul(radius).mul(2));
            value.assign(bandNode(front.sub(s0), width));
          })
          .Else(() => {
            // height: rises from p2.x to p2.y
            const front: TSLNode = p2.x.add(phase.mul(p2.y.sub(p2.x)));
            value.assign(bandNode(front.sub(lz), width));
          });
        sum.addAssign(p1.xyz.mul(value.mul(edge)));
      });
      return vec4(input.rgb.add(select(sky, vec3(0), sum)), input.a);
    })();
  }

  dispose(): void {
    this.scans = [];
  }
}
