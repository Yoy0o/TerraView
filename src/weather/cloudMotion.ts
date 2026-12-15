/**
 * Frame rates the clouds need while the view is quiet (the weather kit's `frameRate`): the
 * shell's drift and the wind of the volumetric clouds may move them at most `CLOUD_MAX_STEP_PX`
 * between two frames. Pure functions.
 */
/** Cloud drift may move the clouds at most this many CSS pixels between two idle frames. */
export const CLOUD_MAX_STEP_PX = 1.5;

/** What `cloudFrameRate` needs to know. */
export interface CloudMotion {
  /** Drift in degrees of longitude per second (sign ignored). */
  speedDegPerSec: number;
  /** Radius of the cloud shell in meters (equatorial radius + layer height). */
  layerRadius: number;
  /** Camera height above the cloud layer in meters. */
  distance: number;
  /** Vertical field of view in degrees. */
  fovDeg: number;
  /** Viewport height in CSS pixels. */
  viewportHeight: number;
}

/**
 * Frames per second the cloud drift needs to move at most `CLOUD_MAX_STEP_PX` per frame:
 * drift speed at the equator (the fastest point of the shell) over the size of a pixel at the
 * view center, looking straight down. With the default 0.5°/s: about 88 fps from 500 km,
 * 22 fps from 2000 km, 2 fps from 20,000 km.
 */
export function cloudFrameRate(m: CloudMotion): number {
  if (!(m.speedDegPerSec !== 0 && m.distance > 0 && m.viewportHeight > 0)) return 0;
  const speed = Math.abs(m.speedDegPerSec) * (Math.PI / 180) * m.layerRadius;
  const metersPerPixel = (m.distance * 2 * Math.tan((m.fovDeg * Math.PI) / 360)) / m.viewportHeight;
  return speed / metersPerPixel / CLOUD_MAX_STEP_PX;
}

/** What `volumetricCloudFrameRate` needs to know. */
export interface VolumetricCloudMotion {
  /** Wind speed, meters per second. */
  windSpeed: number;
  /** Camera height and the cloud layer's base and top, meters above the ellipsoid. */
  cameraHeight: number;
  bottom: number;
  top: number;
  /** Vertical field of view in degrees. */
  fovDeg: number;
  /** Viewport height in CSS pixels. */
  viewportHeight: number;
}

/** Nearest the volumetric clouds are assumed to be, meters (inside the layer they can be anywhere). */
export const VOLUMETRIC_NEAREST_M = 300;

/**
 * Frames per second the wind needs for the volumetric clouds to move at most `CLOUD_MAX_STEP_PX`
 * per frame: the wind across the nearest clouds (the layer's base below it, its top above it,
 * `VOLUMETRIC_NEAREST_M` inside it). With 6 m/s, 50°, 1000 px: about 4 fps from 1 km under the
 * base, 14 fps inside the layer.
 */
export function volumetricCloudFrameRate(m: VolumetricCloudMotion): number {
  if (!(m.windSpeed > 0 && m.viewportHeight > 0)) return 0;
  const gap = m.cameraHeight < m.bottom ? m.bottom - m.cameraHeight : m.cameraHeight > m.top ? m.cameraHeight - m.top : 0;
  const distance = Math.max(VOLUMETRIC_NEAREST_M, gap);
  const metersPerPixel = (distance * 2 * Math.tan((m.fovDeg * Math.PI) / 360)) / m.viewportHeight;
  return m.windSpeed / metersPerPixel / CLOUD_MAX_STEP_PX;
}
