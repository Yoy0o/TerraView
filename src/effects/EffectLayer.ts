/**
 * What every layer of the effects kit shares: a name and an id, `visible`, binding to a level of
 * the indoor tree (`level`, through the public `viewer.indoor.bindings`), a `change` event, and
 * sampling the ground under the positions that give no height (`viewer.surfaceHeight`, again
 * until the samples are reliable and then every few seconds, as finer terrain loads).
 */
import { EventEmitter, type GeoViewer, type LevelBindingOptions } from 'terra-viewer';
import type { GeoPoint } from './effectMath';
import { optionError } from './errors';

/** Options every effect layer takes. */
export interface EffectLayerOptions {
  /** Shown in lists and logs. */
  name?: string;
  /** Default true. */
  visible?: boolean;
  /**
   * Binds the layer to a level of the indoor tree, like `addSplats({ level })`: shown while that
   * level is (`show`), e.g. `{ entity: 'floor-3' }` for a fence drawn only on the third floor.
   * Omit (or null) for a layer shown everywhere.
   */
  level?: LevelBindingOptions | null;
}

/** Events of an effect layer. */
export interface EffectLayerEvents extends Record<string, unknown> {
  /** A setter changed the layer (options, visibility); also after the ground under it was sampled again. */
  change: EffectLayer;
}

/** What a layer gets from its kit. */
export interface EffectHost {
  readonly viewer: GeoViewer;
  /** Kit clock, seconds (stops while `paused`). */
  readonly time: number;
  /** A layer changed: draw again (and refresh which layers animate). */
  changed(): void;
  remove(layer: EffectLayer): void;
}

/** Seconds between two ground samplings once every sample is reliable (finer terrain may still load). */
const GROUND_REFRESH_S = 2;
/** Seconds between two ground samplings while some are not reliable yet. */
const GROUND_RETRY_S = 0.4;
/** Height change that rebuilds a layer's geometry, meters. */
const GROUND_EPSILON = 0.3;

let nextId = 1;

export type EffectLayerKind = 'scan' | 'wall' | 'fly-lines' | 'flow-lines';

export abstract class EffectLayer {
  readonly id = nextId++;
  abstract readonly kind: EffectLayerKind;
  readonly events = new EventEmitter<EffectLayerEvents>();
  name: string;
  private _visible: boolean;
  private bound = false;
  private disposed = false;
  private groundTimer = 0;

  protected constructor(
    protected readonly host: EffectHost,
    options: EffectLayerOptions,
  ) {
    this.name = options.name ?? '';
    this._visible = options.visible ?? true;
  }

  /** Whether the layer is to be drawn (it may still wait for its level, see `shown`). */
  get visible(): boolean {
    return this._visible;
  }

  set visible(value: boolean) {
    if (value === this._visible) return;
    this._visible = value;
    this.notify();
  }

  /** Visible and on its level (when bound). */
  get shown(): boolean {
    if (!this._visible || this.disposed) return false;
    return !this.bound || (this.host.viewer.indoor.bindings.get(this)?.shown ?? false);
  }

  /** Whether the layer moves on its own while shown (the kit keeps its frame rate). */
  abstract get animated(): boolean;

  /** Binds the layer to a level (`EffectLayerOptions.level`), or with null unbinds it. */
  setLevel(level: LevelBindingOptions | null): void {
    const bindings = this.host.viewer.indoor.bindings;
    if (level) {
      bindings.bind(this, level, { onChange: () => this.notify() });
      this.bound = true;
    } else if (this.bound) {
      bindings.unbind(this);
      this.bound = false;
    }
    this.notify();
  }

  /** The level binding, or null. */
  get level(): Readonly<LevelBindingOptions> | null {
    return this.bound ? (this.host.viewer.indoor.bindings.get(this)?.options ?? null) : null;
  }

  /** Removes the layer from its kit and frees its GPU resources. */
  dispose(): void {
    if (this.disposed) return;
    this.host.remove(this);
  }

  /** Called by the kit on every updated frame while the layer is shown: `dt` seconds. Not for hosts. */
  abstract update(dt: number): void;

  /** Called by the kit when the layer is removed (use `dispose()`). Not for hosts. */
  release(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.bound) this.host.viewer.indoor.bindings.unbind(this);
    this.bound = false;
    this.free();
  }

  /** Frees what the layer added (scene objects, GPU resources). */
  protected abstract free(): void;

  protected notify(): void {
    if (this.disposed) return;
    this.host.changed();
    this.events.emit('change', this);
  }

  /**
   * Samples the ground under positions without a height (`heights` NaN there) into `ground`
   * when due; returns true when a value moved by more than a few decimeters (rebuild). `force`
   * samples now.
   */
  protected sampleGround(dt: number, lons: ArrayLike<number>, lats: ArrayLike<number>, heights: ArrayLike<number>, ground: Float64Array, force = false): boolean {
    this.groundTimer -= dt;
    if (!force && this.groundTimer > 0) return false;
    let reliable = true;
    let moved = false;
    for (let i = 0; i < lons.length; i++) {
      if (!Number.isNaN(heights[i])) continue;
      const s = this.host.viewer.surfaceHeight(lons[i], lats[i]);
      if (!s.reliable) reliable = false;
      // Nothing known (0 m) keeps the last value instead of dropping to the ellipsoid.
      if (s.source === 'ellipsoid' && !Number.isNaN(ground[i])) continue;
      if (Number.isNaN(ground[i]) || Math.abs(s.height - ground[i]) > GROUND_EPSILON) {
        ground[i] = s.height;
        moved = true;
      }
    }
    this.groundTimer = reliable ? GROUND_REFRESH_S : GROUND_RETRY_S;
    return moved;
  }
}

/** Longitude, latitude and height (NaN: on the ground) of a position; throws on anything else. */
export function readPoint(p: GeoPoint, option: string): [number, number, number] {
  if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]) || Math.abs(p[1]) > 90) {
    throw optionError(option, '[longitude°, latitude°] or [longitude°, latitude°, height m]');
  }
  const h = p.length > 2 && Number.isFinite(p[2]) ? (p[2] as number) : Number.NaN;
  return [p[0], p[1], h];
}

