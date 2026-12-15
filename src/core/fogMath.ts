/**
 * Fog of a participating medium whose extinction falls off exponentially with height (the
 * viewer's `fog`, M4.10): visibility ↔ extinction (Koschmieder), the optical depth between the
 * camera and a point in closed form, and the Henyey-Greenstein phase. Pure functions, the CPU
 * twins of the shader in `atmosphere/medium.ts` (same formulas, unit tested against a numerical
 * integral), used where there is no fragment: the splat layers' fog, the loading relaxation, stars.
 */

/** −ln 0.02: the optical depth at which a black target's contrast falls to 2 %, the meteorological visibility. */
export const KOSCHMIEDER = -Math.log(0.02);

/** Radius used for the earth's curvature along a fog ray (meters; the WGS84 semi-major axis). */
export const FOG_EARTH_RADIUS = 6_378_137;

/** Scale heights a sample may lie below the reference height (the density stops growing there; keeps exp() finite). */
export const FOG_MAX_DEPTH = 20;

/** Extinction coefficient (1/m) for a visibility in meters (Infinity or ≤ 0 visibility: 0). */
export function extinctionForVisibility(visibility: number): number {
  return visibility > 0 && Number.isFinite(visibility) ? KOSCHMIEDER / visibility : 0;
}

/** Visibility in meters for an extinction coefficient (1/m); Infinity without extinction. */
export function visibilityForExtinction(extinction: number): number {
  return extinction > 0 ? KOSCHMIEDER / extinction : Infinity;
}

/** A medium's density profile: extinction `extinction` (1/m) at `referenceHeight`, falling off by e every `scaleHeight` meters above it. */
export interface FogProfile {
  /** Extinction at the reference height, 1/m (0: no fog). */
  extinction: number;
  /** Height above the ellipsoid where `extinction` holds, meters. */
  referenceHeight: number;
  /** Meters per e-fold of the density; Infinity for a uniform medium. */
  scaleHeight: number;
}

/**
 * Height above the ellipsoid of the point `distance` meters from the camera, `up` meters of it
 * along the camera's vertical: the tangent plane plus the earth's curvature (the ground falls
 * away under a long ray, so a level ray climbs out of a low fog).
 */
export function heightAlong(cameraHeight: number, distance: number, up: number): number {
  const horizontal2 = Math.max(distance * distance - up * up, 0);
  return cameraHeight + up + horizontal2 / (2 * FOG_EARTH_RADIUS);
}

/**
 * Mean of exp(−x) for x going linearly from a to b (both in scale heights, clamped at
 * −`FOG_MAX_DEPTH`): (e^−a − e^−b) / (b − a), its limit e^−a when they meet.
 */
export function meanDensity(a: number, b: number): number {
  const x = Math.max(a, -FOG_MAX_DEPTH);
  const y = Math.max(b, -FOG_MAX_DEPTH);
  const diff = y - x;
  if (Math.abs(diff) < 1e-3) return Math.exp(-(x + y) / 2);
  return (Math.exp(-x) - Math.exp(-y)) / diff;
}

/**
 * Optical depth of the fog between the camera (at `cameraHeight` above the ellipsoid) and a
 * point `distance` meters away at `endHeight`, the density profile integrated along the straight
 * segment with the height varying linearly between its ends: β(h_c) · d · (1 − e^−k) / k, k = Δh / H
 * (the exponential height fog of game engines), written so that neither end overflows.
 */
export function fogOpticalDepth(fog: FogProfile, cameraHeight: number, distance: number, endHeight: number): number {
  if (!(fog.extinction > 0) || !(distance > 0)) return 0;
  const invH = Number.isFinite(fog.scaleHeight) && fog.scaleHeight > 0 ? 1 / fog.scaleHeight : 0;
  const a = (cameraHeight - fog.referenceHeight) * invH;
  const b = (endHeight - fog.referenceHeight) * invH;
  return fog.extinction * distance * meanDensity(a, b);
}

/** Transmittance through the fog from the camera to a point (0–1). */
export function fogTransmittance(fog: FogProfile, cameraHeight: number, distance: number, endHeight: number): number {
  return Math.exp(-fogOpticalDepth(fog, cameraHeight, distance, endHeight));
}

/** Extinction at a height (1/m), the profile capped `FOG_MAX_DEPTH` scale heights below the reference. */
export function extinctionAt(fog: FogProfile, height: number): number {
  if (!(fog.extinction > 0)) return 0;
  const invH = Number.isFinite(fog.scaleHeight) && fog.scaleHeight > 0 ? 1 / fog.scaleHeight : 0;
  return fog.extinction * Math.exp(-Math.max((height - fog.referenceHeight) * invH, -FOG_MAX_DEPTH));
}

/**
 * Henyey-Greenstein phase times 4π (1 for every angle when g = 0): how much more light a
 * droplet scatters at the angle whose cosine is `cosTheta` than an isotropic one would.
 */
export function henyeyGreenstein4Pi(cosTheta: number, g: number): number {
  const denom = 1 + g * g - 2 * g * cosTheta;
  return (1 - g * g) / Math.pow(Math.max(denom, 1e-6), 1.5);
}
