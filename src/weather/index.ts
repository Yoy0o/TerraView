/**
 * `terra-viewer/weather`: weather of the scene as a subpath of the package (roadmap M4.10). One
 * weather state (presets, the host's fields over them, transitions, one wind) drives the clouds
 * (the shell seen from far away, volumetric clouds near the ground, their shadows), the fog and
 * overcast sky (through the main entry's `viewer.fog` / `viewer.skyCover`) and rain and snow.
 * Hosts that do not import it pay nothing; it uses the viewer only through the public API of
 * `terra-viewer` (kept external, so the page has one viewer and one three).
 *
 * ```ts
 * import { weatherKit } from 'terra-viewer/weather';
 * const weather = weatherKit(viewer);
 * weather.set({ preset: 'rain' }, { duration: 5 });
 * weather.set({ visibility: 800 });
 * ```
 *
 * See docs/api.md §1.13 / §3.11 and the guide chapter on weather (docs/guide/weather.md).
 */
export { weatherKit, WeatherKit, DEFAULT_WEATHER_FRAME_RATE } from './WeatherKit';
export type { WeatherTransition, WeatherEvents } from './WeatherKit';
export { WEATHER_PRESETS, weatherPreset, isWeatherPreset, FOG_FADE_HEIGHTS } from './weatherState';
export type { WeatherPreset, WeatherOptions, ResolvedWeather, PrecipitationType, WeatherWind } from './weatherState';
export { CloudLayer, CLOUD_DEFAULTS } from './CloudLayer';
export type { CloudOptions, ResolvedCloudOptions } from './CloudLayer';
export { VOLUMETRIC_CLOUD_DEFAULTS } from './volumetricCloudMath';
export type { VolumetricCloudOptions } from './volumetricCloudMath';
