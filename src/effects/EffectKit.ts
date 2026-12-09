/**
 * The effects kit of a viewer (`effectKit(viewer)`): owns the effect layers (scans, walls, fly
 * and flow lines), the global looks (bloom, LUT), a clock, and the frame rate animated layers
 * need. It plugs into the viewer through public interfaces only: a `ViewerExtension` (per-frame
 * update, frame rate, disposal), post effects in `viewer.postProcessing`, a group in
 * `viewer.scene`, and level bindings in `viewer.indoor.bindings`.
 *
 * Frame rate: while a shown layer animates and the kit is not paused, the kit asks the viewer for
 * `frameRate` frames per second (default 30) instead of the display rate: the view never becomes
 * still (no supersampling), but a quiet view does not draw 60 frames a second for a slow pulse.
 * Paused, or with only still layers, the view settles and supersamples as usual.
 */
import { Group } from 'three';
import type { GeoViewer, ViewerExtension } from 'terra-viewer';
import { DEFAULT_EFFECT_FRAME_RATE, normalizeEffectFrameRate } from './effectMath';
import type { EffectHost, EffectLayer } from './EffectLayer';
import { optionError } from './errors';
import { FlowLineLayer, FlyLineLayer, type FlowLinesOptions, type FlyLinesOptions } from './Lines';
import { ColorLut, SceneBloom } from './Looks';
import { ScanLayer, ScanPass, type ScanOptions } from './Scans';
import { WallLayer, type WallOptions } from './Walls';

/** Any layer of the kit. */
export type AnyEffectLayer = ScanLayer | WallLayer | FlyLineLayer | FlowLineLayer;

const kits = new WeakMap<GeoViewer, EffectKit>();

/**
 * The effects kit of a viewer, created on first use (one per viewer; later calls return the same
 * kit). Disposed with the viewer, or earlier with `kit.dispose()`.
 */
export function effectKit(viewer: GeoViewer): EffectKit {
  let kit = kits.get(viewer);
  if (!kit) {
    kit = new EffectKit(viewer);
    kits.set(viewer, kit);
  }
  return kit;
}

/** Scans, walls, fly lines, flow lines, bloom and LUT of one viewer (`effectKit(viewer)`). */
export class EffectKit {
  /** Group in `viewer.scene` holding the walls and lines (ECEF; not pickable). */
  readonly root = new Group();
  /** Global bloom: off until `bloom.set({ enabled: true })`. */
  readonly bloom: SceneBloom;
  /** Color look-up table: off until `lut.set({ table })`. */
  readonly lut: ColorLut;
  private readonly scanPass: ScanPass;
  private readonly list: AnyEffectLayer[] = [];
  private readonly host: EffectHost;
  private readonly extension: ViewerExtension;
  private _time = 0;
  private _paused = false;
  private _frameRate = DEFAULT_EFFECT_FRAME_RATE;
  private dirty = true;
  private animating = false;
  private disposed = false;

  /** Use `effectKit(viewer)`. */
  constructor(readonly viewer: GeoViewer) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const kit = this;
    this.root.name = 'tv-effects';
    viewer.scene.add(this.root);
    const changed = () => {
      this.dirty = true;
      viewer.requestRender();
    };
    this.host = {
      viewer,
      get time() {
        return kit._time;
      },
      changed,
      remove: (layer) => this.remove(layer as AnyEffectLayer),
    };
    this.scanPass = new ScanPass(() => this._time);
    this.bloom = new SceneBloom(changed);
    this.lut = new ColorLut(changed);
    viewer.postProcessing.add(this.scanPass);
    viewer.postProcessing.add(this.bloom);
    viewer.postProcessing.add(this.lut);
    this.extension = {
      update: (dt) => this.update(dt),
      get frameRate() {
        return kit.animating && !kit._paused ? kit._frameRate : 0;
      },
      dispose: () => this.dispose(),
    };
    viewer.addExtension(this.extension);
  }

  /** Kit clock, seconds since it was created (stops while `paused`): every animation's phase comes from it. */
  get time(): number {
    return this._time;
  }

  set time(value: number) {
    if (!Number.isFinite(value)) throw optionError('EffectKit.time', 'a number of seconds');
    this._time = value;
    this.dirty = true;
    this.viewer.requestRender();
  }

  /** Stops every animation where it is (the view can then become still and supersample). */
  get paused(): boolean {
    return this._paused;
  }

  set paused(value: boolean) {
    this._paused = value === true;
    this.dirty = true;
    this.viewer.requestRender();
  }

  /** Frames per second while something animates, 10–60. Default 30. */
  get frameRate(): number {
    return this._frameRate;
  }

  set frameRate(value: number) {
    this._frameRate = normalizeEffectFrameRate(value);
  }

  /** The layers, in the order they were added. */
  get layers(): readonly AnyEffectLayer[] {
    return this.list;
  }

  /** Adds a scan (circle, radar, line, height). */
  addScan(options: ScanOptions): ScanLayer {
    return this.add(new ScanLayer(this.host, options));
  }

  /** Adds a wall along a path (fence, boundary). */
  addWall(options: WallOptions): WallLayer {
    return this.add(new WallLayer(this.host, this.root, options));
  }

  /** Adds fly lines (arcs from origins to destinations). */
  addFlyLines(options: FlyLinesOptions): FlyLineLayer {
    return this.add(new FlyLineLayer(this.host, this.root, options));
  }

  /** Adds flow lines (dashes moving along paths on the ground). */
  addFlowLines(options: FlowLinesOptions): FlowLineLayer {
    return this.add(new FlowLineLayer(this.host, this.root, options));
  }

  /** Removes a layer and frees it (same as `layer.dispose()`). */
  remove(layer: EffectLayer): void {
    const i = this.list.indexOf(layer as AnyEffectLayer);
    if (i < 0) return;
    this.list.splice(i, 1);
    layer.release();
    this.dirty = true;
    this.viewer.requestRender();
  }

  /** Removes every layer (bloom and LUT keep their settings). */
  clear(): void {
    for (const layer of [...this.list]) this.remove(layer);
  }

  /** Removes every layer and the kit's effects from the viewer. Called by `viewer.dispose()` too. */
  dispose(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    kits.delete(this.viewer);
    this.viewer.removeExtension(this.extension);
    const post = this.viewer.postProcessing;
    for (const e of [this.scanPass, this.bloom, this.lut]) {
      post.remove(e);
      e.dispose();
    }
    this.root.removeFromParent();
  }

  private add<T extends AnyEffectLayer>(layer: T): T {
    if (this.disposed) {
      layer.release();
      throw optionError('EffectKit', 'a kit that is not disposed (call effectKit(viewer) again)');
    }
    this.list.push(layer);
    this.dirty = true;
    this.viewer.requestRender();
    return layer;
  }

  private update(dt: number): boolean {
    if (!this._paused) this._time += dt;
    let animating = false;
    const scans: ScanLayer[] = [];
    for (const layer of this.list) {
      const shown = layer.shown;
      if (shown) {
        layer.update(dt);
        if (layer.animated) animating = true;
        if (layer instanceof ScanLayer) scans.push(layer);
      }
      if (!(layer instanceof ScanLayer)) layer.sync();
    }
    this.scanPass.setScans(scans);
    this.animating = animating;
    const changed = this.dirty;
    this.dirty = false;
    // Animated layers redraw through `frameRate`: a change every frame would hold the full rate.
    return changed;
  }
}
