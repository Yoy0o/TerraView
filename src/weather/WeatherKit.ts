/**
 * The weather kit of a viewer (`weatherKit(viewer)`, roadmap M4.10): one weather state (a preset
 * and the host's fields over it, with transitions) that drives the clouds (the shell seen from far
 * away and the volumetric clouds near the ground), the fog (`viewer.fog`), the overcast sky
 * (`viewer.skyCover`) and the precipitation. It plugs into the viewer through public interfaces
 * only:
 *
 * - a `ViewerExtension`: per-frame update (transitions, the fog following the ground and fading
 *   with height and indoors, the clouds' drift, wind and light from `viewer.environmentState`),
 *   the frame rate the motion needs while the view is quiet, the weather and cloud shadow maps
 *   before the scene pass (`beforeRender`), disposal with the viewer;
 * - post effects in `viewer.postProcessing`: the volumetric clouds (linear stage, order -50) and
 *   the precipitation (after them);
 * - the shell as a mesh in `viewer.scene`;
 * - the cloud shadows as the viewer's sun occlusion map (`viewer.shadows.occlusion`), set while
 *   the settings want them, so the viewer binds them before each of its renders.
 *
 * Until the first `set`, the kit leaves the clouds to the host (`kit.clouds.set`) and the fog,
 * sky cover and precipitation off: hosts that only want clouds keep using it as before.
 */
import { Vector2 } from 'three';
import { EventEmitter, TerraViewError, type EnvironmentState, type GeoViewer, type ViewerExtension } from 'terra-viewer';
import { CloudLayer } from './CloudLayer';
import { cloudFrameRate, volumetricCloudFrameRate } from './cloudMotion';
import { Precipitation } from './Precipitation';
import { heightFade } from './precipitationMath';
import { VolumetricClouds } from './VolumetricClouds';
import {
  fogStrengthFor,
  lerpWeather,
  mixVisibility,
  mixWind,
  resolveWeather,
  skyCoverFor,
  transitionProgress,
  weatherMix,
  WEATHER_PRESETS,
  type ResolvedWeather,
  type WeatherMix,
  type WeatherOptions,
} from './weatherState';

const kits = new WeakMap<GeoViewer, WeatherKit>();
const _size = new Vector2();

/** Frames per second the kit's own motion (precipitation) asks for by default while the view is quiet. */
export const DEFAULT_WEATHER_FRAME_RATE = 30;
/** Seconds the fog takes to follow the ground under the camera (a time constant: no pop over a cliff). */
const FOG_GROUND_LAG = 1.5;
/** Seconds the fog and the precipitation take to fade when the view goes inside a building or comes out. */
const INDOOR_FADE = 0.4;
/** Order-0 spherical harmonic basis value: the sky's average radiance is c₀ · Y₀₀. */
const SH_Y00 = 0.282095;

/**
 * The weather kit of a viewer, created on first use (one per viewer; later calls return the same
 * kit). Disposed with the viewer, or earlier with `kit.dispose()`.
 */
export function weatherKit(viewer: GeoViewer): WeatherKit {
  let kit = kits.get(viewer);
  if (!kit) {
    kit = new WeatherKit(viewer);
    kits.set(viewer, kit);
  }
  return kit;
}

/** Options of a change of weather (`weather.set(options, transition)`). */
export interface WeatherTransition {
  /** Seconds the change takes (default 0: at once). */
  duration?: number;
}

/** Events of the weather kit (`weather.events`). */
export type WeatherEvents = {
  /** The weather was set (`weather` is the new target, as `get()` returns it). */
  change: { weather: ResolvedWeather; duration: number };
  /** A transition reached its target. */
  settled: { weather: ResolvedWeather };
};

/** Weather of one viewer (`weatherKit(viewer)`): clouds, fog, overcast sky, rain and snow. */
export class WeatherKit {
  /**
   * Clouds (hidden by default: `clouds.visible = true`): an animated layer over the imagery seen
   * from far away, volumetric clouds near the ground (`clouds.set({ volumetric })`; on by
   * default from the GPU tier, `viewer.gpu.clouds.volumetric`). After `weather.set` the weather
   * owns their visibility, coverage, layer and wind; their other settings stay the host's.
   */
  readonly clouds: CloudLayer;
  /** `change` (the weather was set), `settled` (a transition ended). */
  readonly events = new EventEmitter<WeatherEvents>();
  private readonly volumetric: VolumetricClouds;
  private readonly precipitation: Precipitation;
  private readonly extension: ViewerExtension;
  /** The weather last set (the target of a transition); null before the first `set`. */
  private target: ResolvedWeather | null = null;
  private from: WeatherMix | null = null;
  private to: WeatherMix | null = null;
  /** What is shown now (between `from` and `to` during a transition). */
  private current: WeatherMix | null = null;
  private elapsed = 0;
  private duration = 0;
  private _transitioning = false;
  private _time = 0;
  private _paused = false;
  private _frameRate = DEFAULT_WEATHER_FRAME_RATE;
  /** Fog reference height following the ground (NaN until the first frame). */
  private fogGround = NaN;
  /** 1 outside, 0 inside a building (eased). */
  private outdoors = 1;
  private dirty = false;
  private disposed = false;

  /** Use `weatherKit(viewer)`. */
  constructor(readonly viewer: GeoViewer) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const kit = this;
    const quality = viewer.gpu.clouds;
    this.clouds = new CloudLayer(viewer.ellipsoid, { volumetric: quality.volumetric });
    this.volumetric = new VolumetricClouds(viewer.renderer, this.clouds, viewer.ellipsoid, quality);
    this.volumetric.onReady = () => viewer.requestRender();
    this.clouds.onChange = () => {
      this.syncShadows();
      viewer.requestRender();
    };
    viewer.scene.add(this.clouds.mesh);
    viewer.postProcessing.add(this.volumetric);
    this.precipitation = new Precipitation(viewer.renderer, viewer.ellipsoid, viewer.gpu.weather);
    viewer.postProcessing.add(this.precipitation);
    this.extension = {
      update: (dt) => this.update(dt),
      beforeRender: () => this.volumetric.renderMaps(),
      get frameRate() {
        return kit.motionFrameRate;
      },
      dispose: () => this.dispose(),
    };
    viewer.addExtension(this.extension);
    this.syncShadows();
  }

  /**
   * Changes the weather: a preset (`{ preset: 'rain' }`), fields over the current weather
   * (`{ visibility: 800 }`), or both (the preset first). With a `duration` (seconds) everything
   * moves there smoothly; a new `set` during a transition starts from what is shown.
   * Throws a `TerraViewError` (`option-invalid`) for an unknown preset.
   */
  set(options: WeatherOptions, transition: WeatherTransition = {}): void {
    if (this.disposed) throw new TerraViewError('option-invalid', 'WeatherKit is disposed (call weatherKit(viewer) again)', { option: 'WeatherKit', expected: 'a kit that is not disposed' });
    const next = resolveWeather(options ?? {}, this.target ?? undefined);
    if (!next) {
      throw new TerraViewError('option-invalid', `WeatherOptions.preset must be one of ${WEATHER_PRESETS.join(', ')}`, { option: 'WeatherOptions.preset', expected: WEATHER_PRESETS.join(' | ') });
    }
    const duration = typeof transition.duration === 'number' && transition.duration > 0 && Number.isFinite(transition.duration) ? transition.duration : 0;
    this.from = this.current ?? this.startingMix();
    this.to = weatherMix(next);
    this.target = next;
    this.elapsed = 0;
    this.duration = duration;
    this._transitioning = true;
    this.dirty = true;
    this.viewer.requestRender();
    this.events.emit('change', { weather: this.get()!, duration });
  }

  /** The weather last set (a copy; during a transition, its target); null before the first `set`. */
  get(): ResolvedWeather | null {
    const t = this.target;
    return t ? { ...t, fogTint: [...t.fogTint], wind: { ...t.wind } } : null;
  }

  /** A transition is running. */
  get transitioning(): boolean {
    return this._transitioning;
  }

  /** Kit clock, seconds since it was created (stops while `paused`): the precipitation's motion comes from it. */
  get time(): number {
    return this._time;
  }

  set time(value: number) {
    if (!Number.isFinite(value)) throw new TerraViewError('option-invalid', 'WeatherKit.time must be a number of seconds', { option: 'WeatherKit.time', expected: 'a number of seconds' });
    this._time = value;
    this.dirty = true;
    this.viewer.requestRender();
  }

  /** Stops the precipitation where it is (the view can then become still and supersample). Clouds keep their own wind. */
  get paused(): boolean {
    return this._paused;
  }

  set paused(value: boolean) {
    this._paused = value === true;
    this.dirty = true;
    this.viewer.requestRender();
  }

  /** Frames per second while rain or snow falls, 10–60 (default 30). */
  get frameRate(): number {
    return this._frameRate;
  }

  set frameRate(value: number) {
    this._frameRate = Number.isFinite(value) ? Math.round(Math.min(60, Math.max(10, value))) : DEFAULT_WEATHER_FRAME_RATE;
  }

  /** Removes the weather from the viewer and frees it (fog and sky cover back off). Called by `viewer.dispose()` too. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    kits.delete(this.viewer);
    this.viewer.removeExtension(this.extension);
    if (this.viewer.shadows.occlusion === this.volumetric.occlusion) this.viewer.shadows.occlusion = null;
    if (this.target) {
      this.viewer.fog.set({ visibility: Infinity });
      this.viewer.skyCover = 0;
    }
    // `remove` disposes the effect.
    this.viewer.postProcessing.remove(this.volumetric);
    this.viewer.postProcessing.remove(this.precipitation);
    this.clouds.mesh.removeFromParent();
    this.clouds.dispose();
  }

  // ---------------------------------------------------------------------------

  /**
   * Frames per second the weather needs while the view is quiet: the shell's drift and the wind
   * of the volumetric clouds move them at most 1.5 px per frame (0 while they hold still).
   */
  private get motionFrameRate(): number {
    if (this.disposed) return 0;
    const viewer = this.viewer;
    const height = viewer.environmentState.cameraHeight;
    let rate = 0;
    if (this.clouds.mesh.visible) {
      const o = this.clouds.getOptions();
      rate = cloudFrameRate({
        speedDegPerSec: o.speed,
        layerRadius: viewer.ellipsoid.radii.x + o.height,
        distance: height - o.height,
        fovDeg: viewer.camera.fov,
        viewportHeight: viewer.renderer.domElement.clientHeight,
      });
    }
    if (this.volumetric.visible) {
      // The wind moves the volumetric clouds (0 m/s: they hold still and the view can be still).
      const v = this.clouds.volumetricOptions;
      rate = Math.max(
        rate,
        volumetricCloudFrameRate({
          windSpeed: v.windSpeed,
          cameraHeight: height,
          bottom: v.bottom,
          top: v.bottom + v.thickness,
          fovDeg: viewer.camera.fov,
          viewportHeight: viewer.renderer.domElement.clientHeight,
        }),
      );
    }
    // Falling rain and snow (0 while paused or none falls).
    return Math.max(rate, this.precipitation.frameRate);
  }

  /** What the first transition starts from: the host's clouds as they are, no fog, no precipitation. */
  private startingMix(): WeatherMix {
    const o = this.clouds.getOptions();
    const v = o.volumetric;
    const start = resolveWeather({
      preset: 'clear',
      cloudCover: o.visible ? o.coverage : 0,
      wind: { speed: v.windSpeed, heading: v.windHeading },
      cloudBase: v.bottom,
      cloudThickness: v.thickness,
      cloudDensity: v.density,
    })!;
    return weatherMix(start);
  }

  private update(dt: number): boolean {
    const viewer = this.viewer;
    const env = viewer.environmentState;
    if (!this._paused) this._time += dt;
    let changed = this.dirty;
    this.dirty = false;
    if (this.target && this.from && this.to) {
      if (this._transitioning) {
        this.elapsed += dt;
        const t = transitionProgress(this.elapsed, this.duration);
        this.current = lerpWeather(this.from, this.to, t);
        this.applyClouds(this.current);
        changed = true;
        if (t >= 1) {
          this._transitioning = false;
          this.events.emit('settled', { weather: this.get()! });
        }
      }
      if (this.current) this.applyAtmosphere(this.current, env, dt);
    }
    this.applyPrecipitation(env, dt);
    this.clouds.update(dt, env.cameraHeight);
    // A local scene shows nothing around its region: no shell either.
    if (env.localScene) this.clouds.mesh.visible = false;
    const size = viewer.renderer.getDrawingBufferSize(_size);
    this.volumetric.update({
      dt,
      camera: viewer.camera,
      cameraHeight: env.cameraHeight,
      lighting: env.lighting,
      sun: env.sunDirection,
      sunColor: env.sunColor,
      sh: env.skyLight,
      // No sky to draw clouds against: a local scene, or a building on the studio backdrop.
      suppressed: env.localScene || env.studioBackdrop,
      width: size.x,
      height: size.y,
    });
    return changed;
  }

  /** Clouds from the weather: shown while there are any, their coverage, layer and the shared wind. */
  private applyClouds(m: WeatherMix): void {
    const wind = mixWind(m);
    this.clouds.set({
      visible: m.cloudCover > 0.02,
      coverage: m.cloudCover,
      volumetric: { bottom: m.cloudBase, thickness: m.cloudThickness, density: m.cloudDensity, windSpeed: wind.speed, windHeading: wind.heading },
    });
  }

  /** Fog and sky cover from the weather, the fog following the ground, fading with height and indoors. */
  private applyAtmosphere(m: WeatherMix, env: Readonly<{ cameraHeight: number; groundHeight: number; indoors: boolean }>, dt: number): void {
    const viewer = this.viewer;
    const ground = Number.isFinite(env.groundHeight) ? env.groundHeight : 0;
    // The fog sits on the ground under the camera, following it with a lag (no pop over a cliff).
    this.fogGround = Number.isNaN(this.fogGround) ? ground : this.fogGround + (ground - this.fogGround) * (1 - Math.exp(-dt / FOG_GROUND_LAG));
    // Inside a building no weather: fade out over INDOOR_FADE, and back.
    const step = dt / INDOOR_FADE;
    this.outdoors = env.indoors ? Math.max(0, this.outdoors - step) : Math.min(1, this.outdoors + step);
    const visibility = mixVisibility(m);
    const strength = fogStrengthFor(env.cameraHeight - ground) * this.outdoors;
    // Quantized so a still camera settles (the lag converges) and supersampling can start.
    const height = Math.round(this.fogGround * 2) / 2;
    viewer.fog.set({
      visibility,
      height,
      scaleHeight: m.invFogHeight > 0 ? 1 / m.invFogHeight : Infinity,
      albedo: m.fogAlbedo,
      tint: m.fogTint,
      visualScale: m.fogVisualScale,
      strength: Math.round(strength * 1000) / 1000,
    });
    viewer.skyCover = skyCoverFor(m.cloudCover);
  }

  /** Rain and snow from the weather: under the cloud base, outdoors, where there is a sky. */
  private applyPrecipitation(env: Readonly<EnvironmentState>, dt: number): void {
    const m = this.current;
    const viewer = this.viewer;
    const ground = Number.isFinite(env.groundHeight) ? env.groundHeight : 0;
    const intensity = m ? m.precipitation : 0;
    const fade = m && intensity > 0 ? heightFade(env.cameraHeight - ground, m.cloudBase - ground) * this.outdoors * (env.studioBackdrop ? 0 : 1) : 0;
    const sh = env.skyLight;
    const wind = m ? { east: m.windEast, north: m.windNorth } : { east: 0, north: 0 };
    this.precipitation.update({
      dt,
      weatherDt: this._paused ? 0 : dt,
      camera: viewer.camera,
      intensity,
      snow: m ? m.snow : 0,
      windEast: wind.east,
      windNorth: wind.north,
      fade,
      light:
        env.lighting && sh && env.sunColor
          ? { skyAverage: [sh[0][0] * SH_Y00, sh[0][1] * SH_Y00, sh[0][2] * SH_Y00], sunColor: env.sunColor, sunDirection: env.sunDirection, cover: viewer.skyCover }
          : null,
      frameRate: this._frameRate,
    });
  }

  /** The cloud shadows are the viewer's sun occlusion map while the settings want them. */
  private syncShadows(): void {
    if (this.disposed) return;
    const shadows = this.viewer.shadows;
    // Another map set by the host is left alone when the clouds do not want theirs.
    if (this.volumetric.wantsShadows) shadows.occlusion = this.volumetric.occlusion;
    else if (shadows.occlusion === this.volumetric.occlusion) shadows.occlusion = null;
  }
}
