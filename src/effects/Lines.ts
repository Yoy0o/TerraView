/**
 * Fly lines and flow lines: glowing lines a few pixels wide, drawn as one batch per layer.
 *
 * - Fly lines (`EffectKit.addFlyLines`): arcs from an origin to a destination (OD links,
 *   migration, routes) with a comet running along each; the arc rises above the great circle
 *   between the ends in proportion to its length.
 * - Flow lines (`EffectKit.addFlowLines`): lines along the ground (roads, pipes, rivers) with
 *   bright dashes moving along them at a speed in meters per second.
 *
 * Positions without a height stand on the ground (`viewer.surfaceHeight`), sampled again when
 * the ground moves.
 */
import { BufferAttribute, BufferGeometry, Mesh, Vector3, type ColorRepresentation, type Object3D } from 'three';
import { arcLift, cyclePhase, densifyPath, linePhase, stripArrays, surfaceDistance, greatCircle, type GeoPoint, type StripLine } from './effectMath';
import { EffectLayer, readPoint, type EffectHost, type EffectLayerOptions } from './EffectLayer';
import { nonNegative, optionError, positive } from './errors';
import { createLineMaterial, type LineUniforms } from './flowMaterials';
import { linearRgb, toLocal } from './geometry';

const DEFAULT_COLOR = '#38d6ff';

/** Options both line layers take. */
interface LineStyleOptions extends EffectLayerOptions {
  /** Color of lines without their own. Default `#38d6ff`. */
  color?: ColorRepresentation;
  /** Brightness multiplier (light added before tone mapping). Default 2. */
  intensity?: number;
  /** Line width, CSS pixels. Default 2 (fly lines) / 3 (flow lines). */
  width?: number;
  /** Brightness of the whole line under the moving light, 0..1. Default 0.15 (fly lines) / 0.2 (flow lines). */
  base?: number;
}

/** A fly line: from an origin to a destination. */
export interface FlyLine {
  from: GeoPoint;
  to: GeoPoint;
  color?: ColorRepresentation;
}

/** Options of `EffectKit.addFlyLines` (and `FlyLineLayer.set`). */
export interface FlyLinesOptions extends LineStyleOptions {
  lines: readonly FlyLine[];
  /** Height of an arc's top above the straight line between its ends, as a share of its length. Default 0.2. */
  arc?: number;
  /** Highest arc top, meters (long lines stay below this). Default 600 000. */
  maxArc?: number;
  /** Seconds for a comet to run from origin to destination; 0: still. Default 2.5. */
  period?: number;
  /** Comet tail as a share of the line, 0..1. Default 0.3. */
  trail?: number;
}

/** A flow line: a path. */
export interface FlowLine {
  /** [longitude°, latitude°] on the ground (lifted by `FlowLinesOptions.lift`) or with a height (meters above the WGS84 ellipsoid). At least 2. */
  positions: readonly GeoPoint[];
  color?: ColorRepresentation;
}

/** Options of `EffectKit.addFlowLines` (and `FlowLineLayer.set`). */
export interface FlowLinesOptions extends LineStyleOptions {
  lines: readonly FlowLine[];
  /** Meters the dashes move per second; 0: still. Default 60. */
  speed?: number;
  /** Meters between two dashes. Default 300. */
  spacing?: number;
  /** Length of a dash (its fading tail), meters. Default 120. */
  trail?: number;
  /** Height above the ground of positions without a height, meters (keeps lines out of the ground between samples). Default 2. */
  lift?: number;
}

const ARC_SAMPLES = 64;
/** Longest step between two samples of a flow line, meters (lines follow the ground). */
const FLOW_STEP = 20;
const FLOW_MAX_SAMPLES = 4096;

/** A sampled line: positions, the input vertex each comes from, fixed heights (NaN: ground). */
interface SampledLine {
  lon: number[];
  lat: number[];
  /** Fixed height of each sample (NaN: on the ground + lift). */
  height: Float64Array;
  /** Height added to the ground or to the fixed height (fly lines: the arc). */
  lift: Float64Array;
  along: number[];
  color: [number, number, number];
  phase: number;
  /** Offset of the line's samples in the layer's flat arrays. */
  offset: number;
  /** Only the ends stand on the ground; the samples between interpolate their heights (fly lines: arcs do not follow the terrain). */
  endsOnly: boolean;
}

abstract class LineLayer<O extends LineStyleOptions> extends EffectLayer {
  /** The lines' mesh (in `EffectKit.root`); not pickable. */
  readonly mesh: Mesh<BufferGeometry>;
  protected readonly uniforms: LineUniforms;
  protected lines: SampledLine[] = [];
  private lons: number[] = [];
  private lats: number[] = [];
  private heights = new Float64Array(0);
  private ground = new Float64Array(0);
  /** The positions changed: sample the ground now (not at the next refresh). */
  private needsSample = true;
  private needsBuild = true;

  protected constructor(host: EffectHost, parent: Object3D, options: O) {
    super(host, options);
    const { material, uniforms } = createLineMaterial();
    this.uniforms = uniforms;
    this.mesh = new Mesh(new BufferGeometry(), material);
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    parent.add(this.mesh);
  }

  /** Samples the lines again (`lines` of the options changed). */
  protected reshape(lines: SampledLine[]): void {
    this.lines = lines;
    let n = 0;
    for (const l of lines) {
      l.offset = n;
      n += l.lon.length;
    }
    this.lons = new Array<number>(n);
    this.lats = new Array<number>(n);
    this.heights = new Float64Array(n);
    for (const l of lines) {
      for (let i = 0; i < l.lon.length; i++) {
        this.lons[l.offset + i] = l.lon[i];
        this.lats[l.offset + i] = l.lat[i];
        // Samples between the ends of an arc are not sampled (0 is a placeholder).
        const between = l.endsOnly && i > 0 && i < l.lon.length - 1;
        this.heights[l.offset + i] = between ? 0 : l.height[i];
      }
    }
    this.ground = new Float64Array(n).fill(Number.NaN);
    this.needsSample = true;
    this.needsBuild = true;
  }

  /** New colors for the lines (same positions): rebuilt without sampling the ground again. */
  protected recolor(colors: (index: number) => [number, number, number]): void {
    this.lines.forEach((l, i) => (l.color = colors(i)));
    this.needsBuild = true;
  }

  protected applyStyle(o: LineStyleOptions, width: number, base: number): void {
    this.uniforms.intensity.value = o.intensity ?? 2;
    this.uniforms.width.value = width * this.host.viewer.renderer.getPixelRatio();
    this.uniforms.params.value.w = base;
  }

  update(dt: number): void {
    const moved = this.sampleGround(dt, this.lons, this.lats, this.heights, this.ground, this.needsSample);
    this.needsSample = false;
    if (moved) this.needsBuild = true;
    if (this.needsBuild) {
      this.build();
      // The ground moved under the lines: a `change` for the host; either way the view draws again.
      if (moved) this.notify();
      else this.host.changed();
    }
    // The pixel ratio can change (window moved to another screen).
    const ratio = this.host.viewer.renderer.getPixelRatio();
    this.uniforms.width.value = this.widthCss * ratio;
    this.animate(this.host.time);
  }

  protected abstract get widthCss(): number;
  protected abstract animate(time: number): void;

  private build(): void {
    const viewer = this.host.viewer;
    const origin = new Vector3();
    let originSet = false;
    const strips: StripLine[] = [];
    for (const l of this.lines) {
      const n = l.lon.length;
      const h = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const k = l.offset + i;
        h[i] = Number.isNaN(this.heights[k]) ? (Number.isNaN(this.ground[k]) ? 0 : this.ground[k]) : this.heights[k];
      }
      if (l.endsOnly && n > 1) {
        for (let i = 1; i < n - 1; i++) {
          const t = i / (n - 1);
          h[i] = Number.isNaN(l.height[i]) ? h[0] + (h[n - 1] - h[0]) * t : l.height[i];
        }
      }
      const points = originSet ? toLocal(viewer.ellipsoid, l.lon, l.lat, h, l.lift, origin, origin) : toLocal(viewer.ellipsoid, l.lon, l.lat, h, l.lift, origin);
      originSet = originSet || n > 0;
      strips.push({ points, along: l.along, color: l.color, phase: l.phase });
    }
    const a = stripArrays(strips);
    // A new geometry, the old one disposed (three frees only a geometry's current attributes).
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(a.position, 3));
    g.setAttribute('prev', new BufferAttribute(a.prev, 3));
    g.setAttribute('next', new BufferAttribute(a.next, 3));
    g.setAttribute('side', new BufferAttribute(a.side, 1));
    g.setAttribute('line', new BufferAttribute(a.line, 3));
    g.setAttribute('color', new BufferAttribute(a.color, 3));
    g.setIndex(new BufferAttribute(a.index, 1));
    g.computeBoundingSphere();
    // The strip is widened on screen: pad the bounds so culling keeps lines at the edge.
    if (g.boundingSphere) g.boundingSphere.radius += 50;
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
    this.mesh.position.copy(origin);
    this.mesh.updateMatrix();
    this.mesh.updateMatrixWorld();
    this.needsBuild = false;
  }

  /** Called by the kit on every frame: shows the mesh while the layer is shown. Not for hosts. */
  sync(): void {
    this.mesh.visible = this.shown && this.mesh.geometry.index !== null && this.lines.length > 0;
  }

  protected free(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as { dispose(): void }).dispose();
  }
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

type ResolvedFly = Required<Omit<FlyLinesOptions, keyof EffectLayerOptions>>;

function resolveFly(o: FlyLinesOptions): ResolvedFly {
  if (!Array.isArray(o.lines)) throw optionError('FlyLinesOptions.lines', 'an array of { from, to }');
  o.lines.forEach((l, i) => {
    readPoint(l?.from, `FlyLinesOptions.lines[${i}].from`);
    readPoint(l?.to, `FlyLinesOptions.lines[${i}].to`);
  });
  return {
    lines: o.lines,
    color: o.color ?? DEFAULT_COLOR,
    intensity: nonNegative(o.intensity ?? 2, 'FlyLinesOptions.intensity'),
    width: positive(o.width ?? 2, 'FlyLinesOptions.width'),
    base: clamp01(o.base ?? 0.15),
    arc: nonNegative(o.arc ?? 0.2, 'FlyLinesOptions.arc'),
    maxArc: nonNegative(o.maxArc ?? 600_000, 'FlyLinesOptions.maxArc'),
    period: nonNegative(o.period ?? 2.5, 'FlyLinesOptions.period'),
    trail: clamp01(o.trail ?? 0.3),
  };
}

/** Fly lines (`EffectKit.addFlyLines`). Change them with `set`, remove them with `dispose()`. */
export class FlyLineLayer extends LineLayer<FlyLinesOptions> {
  readonly kind = 'fly-lines' as const;
  private o: ResolvedFly;

  /** Created by `EffectKit.addFlyLines`. */
  constructor(host: EffectHost, parent: Object3D, options: FlyLinesOptions) {
    // Checked before the base class adds the mesh: bad options leave nothing behind.
    const o = resolveFly(options);
    super(host, parent, options);
    this.o = o;
    this.mesh.name = this.name || 'tv-effects-fly-lines';
    this.sample();
    this.style();
    if (options.level) this.setLevel(options.level);
  }

  /** The current options (normalized). */
  get options(): Readonly<FlyLinesOptions> {
    return { ...this.o, name: this.name, visible: this.visible };
  }

  /** Changes some options (the others keep their values); `lines` replaces every line. */
  set(options: Partial<FlyLinesOptions>): void {
    const next = resolveFly({ ...this.options, ...options } as FlyLinesOptions);
    const reshape = next.lines !== this.o.lines || next.arc !== this.o.arc || next.maxArc !== this.o.maxArc;
    const recolor = next.color !== this.o.color;
    this.o = next;
    if (options.name !== undefined) this.name = options.name;
    if (options.visible !== undefined) this.visible = options.visible;
    if (options.level !== undefined) this.setLevel(options.level);
    if (reshape) this.sample();
    else if (recolor) this.recolor((i) => linearRgb(next.lines[i].color ?? next.color));
    this.style();
    this.notify();
  }

  get animated(): boolean {
    return this.o.period > 0 && this.lines.length > 0;
  }

  protected get widthCss(): number {
    return this.o.width;
  }

  protected animate(time: number): void {
    this.uniforms.params.value.y = cyclePhase(time, this.o.period);
  }

  private style(): void {
    this.applyStyle(this.o, this.o.width, this.o.base);
    this.uniforms.params.value.x = 0;
    this.uniforms.params.value.z = this.o.trail;
    this.animate(this.host.time);
  }

  private sample(): void {
    const lines: SampledLine[] = this.o.lines.map((l, index) => {
      const [lon0, lat0, h0] = readPoint(l.from, 'FlyLine.from');
      const [lon1, lat1, h1] = readPoint(l.to, 'FlyLine.to');
      const length = surfaceDistance(lon0, lat0, lon1, lat1);
      const peak = Math.min(this.o.maxArc, length * this.o.arc);
      const n = ARC_SAMPLES + 1;
      const s: SampledLine = { lon: [], lat: [], height: new Float64Array(n), lift: new Float64Array(n), along: [], color: linearRgb(l.color ?? this.o.color), phase: linePhase(index), offset: 0, endsOnly: true };
      const bothFixed = !Number.isNaN(h0) && !Number.isNaN(h1);
      for (let i = 0; i < n; i++) {
        const t = i / ARC_SAMPLES;
        const [lon, lat] = greatCircle(lon0, lat0, lon1, lat1, t);
        s.lon.push(lon);
        s.lat.push(lat);
        // Fixed ends interpolate; otherwise every sample rests on the ground under it (plus the arc).
        s.height[i] = bothFixed ? h0 + (h1 - h0) * t : i === 0 && !Number.isNaN(h0) ? h0 : i === n - 1 && !Number.isNaN(h1) ? h1 : Number.NaN;
        s.lift[i] = arcLift(t, peak);
        s.along.push(length * t);
      }
      return s;
    });
    this.reshape(lines);
  }
}

type ResolvedFlow = Required<Omit<FlowLinesOptions, keyof EffectLayerOptions>>;

function resolveFlow(o: FlowLinesOptions): ResolvedFlow {
  if (!Array.isArray(o.lines)) throw optionError('FlowLinesOptions.lines', 'an array of { positions }');
  o.lines.forEach((l, i) => {
    if (!Array.isArray(l?.positions) || l.positions.length < 2) throw optionError(`FlowLinesOptions.lines[${i}].positions`, 'at least 2 positions');
    l.positions.forEach((p: GeoPoint, k: number) => readPoint(p, `FlowLinesOptions.lines[${i}].positions[${k}]`));
  });
  return {
    lines: o.lines,
    color: o.color ?? DEFAULT_COLOR,
    intensity: nonNegative(o.intensity ?? 2, 'FlowLinesOptions.intensity'),
    width: positive(o.width ?? 3, 'FlowLinesOptions.width'),
    base: clamp01(o.base ?? 0.2),
    speed: nonNegative(o.speed ?? 60, 'FlowLinesOptions.speed'),
    spacing: positive(o.spacing ?? 300, 'FlowLinesOptions.spacing'),
    trail: positive(o.trail ?? 120, 'FlowLinesOptions.trail'),
    lift: o.lift ?? 2,
  };
}

/** Flow lines (`EffectKit.addFlowLines`). Change them with `set`, remove them with `dispose()`. */
export class FlowLineLayer extends LineLayer<FlowLinesOptions> {
  readonly kind = 'flow-lines' as const;
  private o: ResolvedFlow;

  /** Created by `EffectKit.addFlowLines`. */
  constructor(host: EffectHost, parent: Object3D, options: FlowLinesOptions) {
    // Checked before the base class adds the mesh: bad options leave nothing behind.
    const o = resolveFlow(options);
    super(host, parent, options);
    this.o = o;
    this.mesh.name = this.name || 'tv-effects-flow-lines';
    this.sample();
    this.style();
    if (options.level) this.setLevel(options.level);
  }

  /** The current options (normalized). */
  get options(): Readonly<FlowLinesOptions> {
    return { ...this.o, name: this.name, visible: this.visible };
  }

  /** Changes some options (the others keep their values); `lines` replaces every line. */
  set(options: Partial<FlowLinesOptions>): void {
    const next = resolveFlow({ ...this.options, ...options } as FlowLinesOptions);
    const reshape = next.lines !== this.o.lines || next.lift !== this.o.lift;
    const recolor = next.color !== this.o.color;
    this.o = next;
    if (options.name !== undefined) this.name = options.name;
    if (options.visible !== undefined) this.visible = options.visible;
    if (options.level !== undefined) this.setLevel(options.level);
    if (reshape) this.sample();
    else if (recolor) this.recolor((i) => linearRgb(next.lines[i].color ?? next.color));
    this.style();
    this.notify();
  }

  get animated(): boolean {
    return this.o.speed > 0 && this.lines.length > 0;
  }

  protected get widthCss(): number {
    return this.o.width;
  }

  protected animate(time: number): void {
    // The shift is wrapped on the CPU (float64): the shader never sees a large time × speed.
    const span = this.o.spacing;
    const shift = (time * this.o.speed) % span;
    this.uniforms.params.value.y = shift < 0 ? shift + span : shift;
  }

  private style(): void {
    this.applyStyle(this.o, this.o.width, this.o.base);
    this.uniforms.params.value.x = 1;
    this.uniforms.params.value.z = this.o.trail;
    this.uniforms.extra.value.x = this.o.spacing;
    this.animate(this.host.time);
  }

  private sample(): void {
    const lines: SampledLine[] = this.o.lines.map((l, index) => {
      const pts = l.positions.map((p: GeoPoint) => readPoint(p, 'FlowLine.positions'));
      const path = densifyPath(
        pts.map((p) => p[0]),
        pts.map((p) => p[1]),
        FLOW_STEP,
        FLOW_MAX_SAMPLES,
      );
      const n = path.lon.length;
      const s: SampledLine = { lon: path.lon, lat: path.lat, height: new Float64Array(n), lift: new Float64Array(n), along: path.along, color: linearRgb(l.color ?? this.o.color), phase: linePhase(index), offset: 0, endsOnly: false };
      for (let i = 0; i < n; i++) {
        const a = pts[path.from[i]];
        const b = pts[Math.min(pts.length - 1, path.from[i] + 1)];
        const t = path.t[i];
        const fixed = !Number.isNaN(a[2]) && !Number.isNaN(b[2]);
        s.height[i] = fixed ? a[2] + (b[2] - a[2]) * t : t === 0 && !Number.isNaN(a[2]) ? a[2] : Number.NaN;
        s.lift[i] = Number.isNaN(s.height[i]) ? this.o.lift : 0;
      }
      return s;
    });
    this.reshape(lines);
  }
}
