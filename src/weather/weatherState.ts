/**
 * Weather as one state (M4.10): presets, merging the host's fields over them, and the numbers a
 * transition interpolates. Pure functions, no three.js, unit tested (`tests/weather.test.ts`).
 *
 * - A preset fills in every field; the fields given with it override it (`resolveWeather`).
 * - Transitions interpolate a numeric form of the state (`WeatherMix`): visibility as extinction
 *   (so "no fog" → 500 m thickens evenly instead of jumping from infinity), the fog's scale height
 *   as its inverse, the wind as a velocity vector (a turning wind passes through calm instead of
 *   spinning the clouds round), rain → snow as a share that crossfades the particles.
 */

/** Named weather states (`weather.set({ preset })`). */
export type WeatherPreset = 'clear' | 'cloudy' | 'overcast' | 'rain' | 'storm' | 'snow' | 'fog' | 'haze';

export const WEATHER_PRESETS: readonly WeatherPreset[] = ['clear', 'cloudy', 'overcast', 'rain', 'storm', 'snow', 'fog', 'haze'];

export type PrecipitationType = 'rain' | 'snow';

/** Wind near the ground: meters per second toward `heading` (degrees clockwise from north, the direction it blows to). */
export interface WeatherWind {
  speed: number;
  heading: number;
}

/** Fields of `weather.set`. A preset is applied first, the other fields override it; fields left out keep their value. */
export interface WeatherOptions {
  /** Start from a preset (every field), then apply the fields given with it. */
  preset?: WeatherPreset;
  /** Share of the sky covered by clouds, 0–1: the clouds' coverage, and an overcast sky above about 0.5 (`viewer.skyCover`). */
  cloudCover?: number;
  /** Rain or snow intensity, 0–1 (0: none). */
  precipitation?: number;
  precipitationType?: PrecipitationType;
  /** Meteorological visibility near the ground, meters (Koschmieder, 2 % contrast); `Infinity` for no fog. */
  visibility?: number;
  /** Meters per e-fold of the fog's density above the ground (low for ground fog); `Infinity` for a uniform fog. */
  fogHeight?: number;
  /** Fog density in the picture only, 0–4 (default 1): the loading keeps following `visibility`. */
  fogVisualScale?: number;
  /** Share of the fog's extinction that scatters, 0–1: 0.9 white fog, lower for grey haze and smog. */
  fogAlbedo?: number;
  /** Color of the fog's scattered light, linear RGB 0–1 (warm for smog). */
  fogTint?: readonly [number, number, number];
  /** Wind near the ground; shared by the volumetric clouds, the precipitation and the fog's drift. */
  wind?: Partial<WeatherWind>;
  /** Volumetric cloud base and thickness above the ellipsoid, meters, and their density multiple (0.1–4). */
  cloudBase?: number;
  cloudThickness?: number;
  cloudDensity?: number;
}

/** Every field of the weather (`weather.get()`). `preset` is the preset last applied, null when none was. */
export interface ResolvedWeather {
  preset: WeatherPreset | null;
  cloudCover: number;
  precipitation: number;
  precipitationType: PrecipitationType;
  visibility: number;
  fogHeight: number;
  fogVisualScale: number;
  fogAlbedo: number;
  fogTint: [number, number, number];
  wind: WeatherWind;
  cloudBase: number;
  cloudThickness: number;
  cloudDensity: number;
}

type PresetFields = Omit<ResolvedWeather, 'preset'>;

const WHITE: [number, number, number] = [1, 1, 1];

/** Preset table: every field of every preset (`weatherPreset`). Clouds as the volumetric layer sees them. */
const PRESETS: Record<WeatherPreset, PresetFields> = {
  clear: { cloudCover: 0.15, precipitation: 0, precipitationType: 'rain', visibility: Infinity, fogHeight: 1500, fogVisualScale: 1, fogAlbedo: 0.9, fogTint: WHITE, wind: { speed: 4, heading: 60 }, cloudBase: 1800, cloudThickness: 1500, cloudDensity: 0.8 },
  cloudy: { cloudCover: 0.55, precipitation: 0, precipitationType: 'rain', visibility: Infinity, fogHeight: 1500, fogVisualScale: 1, fogAlbedo: 0.9, fogTint: WHITE, wind: { speed: 6, heading: 60 }, cloudBase: 1500, cloudThickness: 2500, cloudDensity: 1 },
  overcast: { cloudCover: 0.95, precipitation: 0, precipitationType: 'rain', visibility: 20_000, fogHeight: 1500, fogVisualScale: 1, fogAlbedo: 0.85, fogTint: WHITE, wind: { speed: 7, heading: 60 }, cloudBase: 1000, cloudThickness: 2500, cloudDensity: 1.4 },
  rain: { cloudCover: 0.88, precipitation: 0.6, precipitationType: 'rain', visibility: 6000, fogHeight: 900, fogVisualScale: 1, fogAlbedo: 0.85, fogTint: WHITE, wind: { speed: 5, heading: 60 }, cloudBase: 800, cloudThickness: 3500, cloudDensity: 1.6 },
  storm: { cloudCover: 1, precipitation: 1, precipitationType: 'rain', visibility: 2000, fogHeight: 700, fogVisualScale: 1, fogAlbedo: 0.8, fogTint: WHITE, wind: { speed: 12, heading: 60 }, cloudBase: 600, cloudThickness: 6000, cloudDensity: 2 },
  snow: { cloudCover: 0.9, precipitation: 0.6, precipitationType: 'snow', visibility: 2500, fogHeight: 800, fogVisualScale: 1, fogAlbedo: 0.95, fogTint: WHITE, wind: { speed: 3, heading: 60 }, cloudBase: 900, cloudThickness: 2500, cloudDensity: 1.3 },
  fog: { cloudCover: 0.7, precipitation: 0, precipitationType: 'rain', visibility: 400, fogHeight: 150, fogVisualScale: 1, fogAlbedo: 0.95, fogTint: WHITE, wind: { speed: 1.5, heading: 60 }, cloudBase: 1200, cloudThickness: 1500, cloudDensity: 1 },
  haze: { cloudCover: 0.3, precipitation: 0, precipitationType: 'rain', visibility: 4000, fogHeight: 1500, fogVisualScale: 1, fogAlbedo: 0.6, fogTint: [0.95, 0.88, 0.75], wind: { speed: 1, heading: 60 }, cloudBase: 2000, cloudThickness: 1500, cloudDensity: 0.7 },
};

/** Whether a name is a preset. */
export function isWeatherPreset(name: unknown): name is WeatherPreset {
  return typeof name === 'string' && (WEATHER_PRESETS as readonly string[]).includes(name);
}

/** Every field of a preset (a new object). */
export function weatherPreset(name: WeatherPreset): ResolvedWeather {
  const p = PRESETS[name];
  return { ...p, preset: name, fogTint: [...p.fogTint], wind: { ...p.wind } };
}

/** The weather before any `set`: clear, with the fields a host's clouds keep. */
export const DEFAULT_WEATHER: Readonly<ResolvedWeather> = Object.freeze(weatherPreset('clear'));

function num(v: unknown, lo: number, hi: number): number | undefined {
  return typeof v === 'number' && !Number.isNaN(v) ? Math.min(hi, Math.max(lo, v)) : undefined;
}

function wrapDegrees(d: number): number {
  return ((d % 360) + 360) % 360;
}

/**
 * The weather after `options` over `base`: the preset first (all fields), then each valid field;
 * invalid values are dropped. Returns null for an unknown preset name.
 */
export function resolveWeather(options: WeatherOptions, base: Readonly<ResolvedWeather> = DEFAULT_WEATHER): ResolvedWeather | null {
  if (options.preset !== undefined && !isWeatherPreset(options.preset)) return null;
  const w: ResolvedWeather = options.preset ? weatherPreset(options.preset) : { ...base, fogTint: [...base.fogTint], wind: { ...base.wind } };
  const set = <K extends keyof ResolvedWeather>(key: K, v: ResolvedWeather[K] | undefined) => {
    if (v !== undefined) w[key] = v;
  };
  set('cloudCover', num(options.cloudCover, 0, 1));
  set('precipitation', num(options.precipitation, 0, 1));
  if (options.precipitationType === 'rain' || options.precipitationType === 'snow') w.precipitationType = options.precipitationType;
  if (typeof options.visibility === 'number' && options.visibility > 0) w.visibility = Math.max(options.visibility, 20);
  if (typeof options.fogHeight === 'number' && options.fogHeight > 0) w.fogHeight = Math.max(options.fogHeight, 10);
  set('fogVisualScale', num(options.fogVisualScale, 0, 4));
  set('fogAlbedo', num(options.fogAlbedo, 0, 1));
  const t = options.fogTint;
  if (Array.isArray(t) && t.length === 3 && t.every((c) => typeof c === 'number' && Number.isFinite(c))) w.fogTint = [num(t[0], 0, 1)!, num(t[1], 0, 1)!, num(t[2], 0, 1)!];
  if (options.wind && typeof options.wind === 'object') {
    const speed = num(options.wind.speed, 0, 60);
    if (speed !== undefined) w.wind.speed = speed;
    if (typeof options.wind.heading === 'number' && Number.isFinite(options.wind.heading)) w.wind.heading = wrapDegrees(options.wind.heading);
  }
  set('cloudBase', num(options.cloudBase, 0, 15_000));
  set('cloudThickness', num(options.cloudThickness, 200, 10_000));
  set('cloudDensity', num(options.cloudDensity, 0.1, 4));
  // Fields over a preset: it no longer describes the weather exactly, but stays the last one applied.
  return w;
}

/** The numbers a transition interpolates (see the file header). */
export interface WeatherMix {
  cloudCover: number;
  precipitation: number;
  /** Share of the precipitation that is snow, 0–1. */
  snow: number;
  /** Fog extinction near the ground, 1/m (0: none): −ln 0.02 / visibility. */
  extinction: number;
  /** 1 / fog scale height (0: uniform). */
  invFogHeight: number;
  fogVisualScale: number;
  fogAlbedo: number;
  fogTint: [number, number, number];
  /** Wind velocity toward east and north, m/s. */
  windEast: number;
  windNorth: number;
  cloudBase: number;
  cloudThickness: number;
  cloudDensity: number;
}

const KOSCHMIEDER = -Math.log(0.02);
const DEG = Math.PI / 180;

export function weatherMix(w: Readonly<ResolvedWeather>): WeatherMix {
  const h = w.wind.heading * DEG;
  return {
    cloudCover: w.cloudCover,
    precipitation: w.precipitation,
    snow: w.precipitationType === 'snow' ? 1 : 0,
    extinction: Number.isFinite(w.visibility) ? KOSCHMIEDER / w.visibility : 0,
    invFogHeight: Number.isFinite(w.fogHeight) ? 1 / w.fogHeight : 0,
    fogVisualScale: w.fogVisualScale,
    fogAlbedo: w.fogAlbedo,
    fogTint: [...w.fogTint],
    windEast: w.wind.speed * Math.sin(h),
    windNorth: w.wind.speed * Math.cos(h),
    cloudBase: w.cloudBase,
    cloudThickness: w.cloudThickness,
    cloudDensity: w.cloudDensity,
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** The mix `t` (0–1) of the way from `a` to `b`. */
export function lerpWeather(a: Readonly<WeatherMix>, b: Readonly<WeatherMix>, t: number): WeatherMix {
  // The ends exactly (a + (b − a) is not always b in floating point).
  if (!(t > 0)) return { ...a, fogTint: [...a.fogTint] };
  if (t >= 1) return { ...b, fogTint: [...b.fogTint] };
  const k = t;
  // The fog thickens or clears evenly; the end where it stays off keeps its height (no ramp of a fog that is not there).
  const invFogHeight = a.extinction === 0 ? b.invFogHeight : b.extinction === 0 ? a.invFogHeight : lerp(a.invFogHeight, b.invFogHeight, k);
  return {
    cloudCover: lerp(a.cloudCover, b.cloudCover, k),
    precipitation: lerp(a.precipitation, b.precipitation, k),
    snow: lerp(a.snow, b.snow, k),
    extinction: lerp(a.extinction, b.extinction, k),
    invFogHeight,
    fogVisualScale: lerp(a.fogVisualScale, b.fogVisualScale, k),
    fogAlbedo: lerp(a.fogAlbedo, b.fogAlbedo, k),
    fogTint: [lerp(a.fogTint[0], b.fogTint[0], k), lerp(a.fogTint[1], b.fogTint[1], k), lerp(a.fogTint[2], b.fogTint[2], k)],
    windEast: lerp(a.windEast, b.windEast, k),
    windNorth: lerp(a.windNorth, b.windNorth, k),
    cloudBase: lerp(a.cloudBase, b.cloudBase, k),
    cloudThickness: lerp(a.cloudThickness, b.cloudThickness, k),
    cloudDensity: lerp(a.cloudDensity, b.cloudDensity, k),
  };
}

/** Wind speed (m/s) and heading (degrees clockwise from north, where it blows to) of a mix. */
export function mixWind(m: Readonly<WeatherMix>): WeatherWind {
  const speed = Math.hypot(m.windEast, m.windNorth);
  return { speed, heading: speed > 1e-6 ? wrapDegrees(Math.atan2(m.windEast, m.windNorth) / DEG) : 0 };
}

/** Visibility (m) of a mix; Infinity without fog. */
export function mixVisibility(m: Readonly<WeatherMix>): number {
  return m.extinction > 0 ? KOSCHMIEDER / m.extinction : Infinity;
}

/** Eased progress of a transition (smoothstep of elapsed / duration; 1 when the duration is 0). */
export function transitionProgress(elapsed: number, duration: number): number {
  if (!(duration > 0)) return 1;
  const t = Math.min(1, Math.max(0, elapsed / duration));
  return t * t * (3 - 2 * t);
}

/** Sky cover (`viewer.skyCover`) for a cloud cover: none up to half the sky, overcast from 95 %. */
export function skyCoverFor(cloudCover: number): number {
  const t = Math.min(1, Math.max(0, (cloudCover - 0.5) / 0.45));
  return t * t * (3 - 2 * t);
}

/** Camera heights above the ground (meters) over which the fog fades out: weather is local, the globe view stays clear. */
export const FOG_FADE_HEIGHTS: readonly [number, number] = [20_000, 60_000];

/** Fog strength (0–1) for the camera's height above the ground. */
export function fogStrengthFor(heightAboveGround: number): number {
  const [a, b] = FOG_FADE_HEIGHTS;
  const t = Math.min(1, Math.max(0, (heightAboveGround - a) / (b - a)));
  return 1 - t * t * (3 - 2 * t);
}
