/**
 * `terra-viewer/weather`: weather of the scene as a subpath of the package. For now the clouds
 * (the shell seen from far away, volumetric clouds near the ground, their shadows); fog,
 * overcast skies and precipitation follow (roadmap M4.10). Hosts that do not import it pay
 * nothing; it uses the viewer only through the public API of `terra-viewer` (kept external, so
 * the page has one viewer and one three).
 *
 * ```ts
 * import { weatherKit } from 'terra-viewer/weather';
 * const weather = weatherKit(viewer);
 * weather.clouds.set({ visible: true, coverage: 0.6, volumetric: { bottom: 1500 } });
 * ```
 *
 * See docs/api.md §1.13 / §3.11 and the guide chapter on lighting and clouds (docs/guide/environment.md).
 */
export { weatherKit, WeatherKit } from './WeatherKit';
export { CloudLayer, CLOUD_DEFAULTS } from './CloudLayer';
export type { CloudOptions, ResolvedCloudOptions } from './CloudLayer';
export { VOLUMETRIC_CLOUD_DEFAULTS } from './volumetricCloudMath';
export type { VolumetricCloudOptions } from './volumetricCloudMath';
