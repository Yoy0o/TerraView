/**
 * Dynamic walls (`EffectKit.addWall`): a glowing vertical band along a path, an electronic fence
 * around a site, a boundary on the ground. The path is sampled every few meters on great circles,
 * each sample stands on the ground (or at the height given with its vertex), and the mesh is
 * rebuilt when the ground under it moves (finer terrain, 3D Tiles loaded).
 */
import { BufferAttribute, BufferGeometry, Mesh, Vector3, type ColorRepresentation, type Object3D } from 'three';
import { cyclePhase, densifyPath, wallArrays, type GeoPoint, type PathSamples } from './effectMath';
import { EffectLayer, readPoint, type EffectHost, type EffectLayerOptions } from './EffectLayer';
import { nonNegative, optionError, positive } from './errors';
import { createWallMaterial, WALL_PATTERNS, type WallPattern, type WallUniforms } from './flowMaterials';
import { setLinearColor, toLocal } from './geometry';

/** Options of `EffectKit.addWall` (and `WallLayer.set`). */
export interface WallOptions extends EffectLayerOptions {
  /** The path: [longitude°, latitude°] on the ground or [longitude°, latitude°, height m] (WGS84 ellipsoid height of the wall's foot). At least 2. */
  positions: readonly GeoPoint[];
  /** Joins the last position back to the first (a fence around an area). Default false. */
  closed?: boolean;
  /** Wall height, meters. Default 40. */
  height?: number;
  /** Default `#38d6ff`. */
  color?: ColorRepresentation;
  /** Brightness multiplier (light added before tone mapping). Default 1.5. */
  intensity?: number;
  /** Default `rise`. */
  pattern?: WallPattern;
  /** Seconds per cycle of the pattern; 0: still. Default 2. */
  period?: number;
  /** rise: bands on the wall at once (default 3). */
  bands?: number;
  /** flow: meters between two bright bands running along the wall (default 200). */
  spacing?: number;
}

type ResolvedWall = Required<Omit<WallOptions, keyof EffectLayerOptions>>;

/** Longest step between two samples of a wall, meters (the foot follows the ground between the vertices). */
const WALL_STEP = 15;
const WALL_MAX_SAMPLES = 2048;

function resolve(o: WallOptions): ResolvedWall {
  if (!Array.isArray(o.positions) || o.positions.length < 2) throw optionError('WallOptions.positions', 'at least 2 positions');
  o.positions.forEach((p, i) => readPoint(p, `WallOptions.positions[${i}]`));
  const pattern = o.pattern ?? 'rise';
  if (!WALL_PATTERNS.includes(pattern)) throw optionError('WallOptions.pattern', `one of ${WALL_PATTERNS.join(', ')}`);
  return {
    positions: o.positions,
    closed: o.closed ?? false,
    height: positive(o.height ?? 40, 'WallOptions.height'),
    color: o.color ?? '#38d6ff',
    intensity: nonNegative(o.intensity ?? 1.5, 'WallOptions.intensity'),
    pattern,
    period: nonNegative(o.period ?? 2, 'WallOptions.period'),
    bands: Math.max(1, Math.round(o.bands ?? 3)),
    spacing: positive(o.spacing ?? 200, 'WallOptions.spacing'),
  };
}

/** A wall (`EffectKit.addWall`). Change it with `set`, remove it with `dispose()`. */
export class WallLayer extends EffectLayer {
  readonly kind = 'wall' as const;
  /** The wall's mesh (in `EffectKit.root`); not pickable. */
  readonly mesh: Mesh<BufferGeometry>;
  private o: ResolvedWall;
  private readonly uniforms: WallUniforms;
  private path: PathSamples = { lon: [], lat: [], from: [], t: [], along: [] };
  private heights = new Float64Array(0);
  private ground = new Float64Array(0);
  private needsBuild = true;

  /** Created by `EffectKit.addWall`. */
  constructor(host: EffectHost, parent: Object3D, options: WallOptions) {
    super(host, options);
    this.o = resolve(options);
    const { material, uniforms } = createWallMaterial();
    this.uniforms = uniforms;
    this.mesh = new Mesh(new BufferGeometry(), material);
    this.mesh.name = this.name || 'tv-effects-wall';
    this.mesh.frustumCulled = true;
    this.mesh.matrixAutoUpdate = false;
    this.mesh.visible = false;
    parent.add(this.mesh);
    this.resample();
    this.applyLook();
    if (options.level) this.setLevel(options.level);
  }

  /** The current options (normalized). */
  get options(): Readonly<WallOptions> {
    return { ...this.o, name: this.name, visible: this.visible };
  }

  /** Changes some options (the others keep their values). */
  set(options: Partial<WallOptions>): void {
    const next = resolve({ ...this.options, ...options } as WallOptions);
    const reshape = next.positions !== this.o.positions || next.closed !== this.o.closed || next.height !== this.o.height;
    this.o = next;
    if (options.name !== undefined) this.name = options.name;
    if (options.visible !== undefined) this.visible = options.visible;
    if (options.level !== undefined) this.setLevel(options.level);
    if (reshape) this.resample();
    this.applyLook();
    this.notify();
  }

  get animated(): boolean {
    return this.o.period > 0 && this.o.pattern !== 'glow';
  }

  update(dt: number): void {
    const p = this.path;
    const moved = this.sampleGround(dt, p.lon, p.lat, this.heights, this.ground, this.needsBuild);
    if (moved) this.needsBuild = true;
    if (this.needsBuild) {
      this.build();
      // The ground moved under the wall: a `change` for the host; either way the view draws again.
      if (moved) this.notify();
      else this.host.changed();
    }
    this.uniforms.params.value.y = cyclePhase(this.host.time, this.o.period);
  }

  private applyLook(): void {
    setLinearColor(this.uniforms.color.value, this.o.color, this.o.intensity);
    const o = this.o;
    this.uniforms.params.value.set(WALL_PATTERNS.indexOf(o.pattern), cyclePhase(this.host.time, o.period), o.pattern === 'flow' ? o.spacing : o.bands, 0);
  }

  private resample(): void {
    const pts = this.o.positions.map((p, i) => readPoint(p, `WallOptions.positions[${i}]`));
    if (this.o.closed) {
      const a = pts[0];
      const b = pts[pts.length - 1];
      if (a[0] !== b[0] || a[1] !== b[1]) pts.push(a);
    }
    this.path = densifyPath(
      pts.map((p) => p[0]),
      pts.map((p) => p[1]),
      WALL_STEP,
      WALL_MAX_SAMPLES,
    );
    const n = this.path.lon.length;
    // A sample between two vertices with heights interpolates them; otherwise it stands on the ground.
    this.heights = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const a = pts[this.path.from[i]];
      const b = pts[Math.min(pts.length - 1, this.path.from[i] + 1)];
      const t = this.path.t[i];
      this.heights[i] = Number.isNaN(a[2]) || Number.isNaN(b[2]) ? (t === 0 ? a[2] : t === 1 ? b[2] : Number.NaN) : a[2] + (b[2] - a[2]) * t;
    }
    this.ground = new Float64Array(n).fill(Number.NaN);
    this.needsBuild = true;
  }

  private build(): void {
    const p = this.path;
    const n = p.lon.length;
    const foot = new Float64Array(n);
    for (let i = 0; i < n; i++) foot[i] = Number.isNaN(this.heights[i]) ? (Number.isNaN(this.ground[i]) ? 0 : this.ground[i]) : this.heights[i];
    const viewer = this.host.viewer;
    const origin = new Vector3();
    const bottom = toLocal(viewer.ellipsoid, p.lon, p.lat, foot, 0, origin);
    const top = toLocal(viewer.ellipsoid, p.lon, p.lat, foot, this.o.height, origin, origin);
    const arrays = wallArrays(bottom, top, p.along);
    // A new geometry, the old one disposed: three frees the GPU buffers of a geometry's current
    // attributes only, so attributes replaced on a live geometry would stay allocated.
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(arrays.position, 3));
    g.setAttribute('uv', new BufferAttribute(arrays.uv, 2));
    g.setIndex(new BufferAttribute(arrays.index, 1));
    g.computeBoundingSphere();
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
    this.mesh.position.copy(origin);
    this.mesh.updateMatrix();
    this.mesh.updateMatrixWorld();
    this.needsBuild = false;
  }

  /** Called by the kit on every frame: shows the mesh while the layer is shown. Not for hosts. */
  sync(): void {
    this.mesh.visible = this.shown && this.mesh.geometry.index !== null;
  }

  protected free(): void {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as { dispose(): void }).dispose();
  }
}
