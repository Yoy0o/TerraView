/**
 * Small geometry helpers of the effects kit: positions in degrees and meters to float32 vertices
 * relative to a mesh origin (RTC: the ECEF offsets are taken in float64 first), and colors.
 */
import { Color, Vector3, type ColorRepresentation } from 'three';
import type { Ellipsoid } from 'terra-viewer';

const DEG = Math.PI / 180;
const _p = new Vector3();

/**
 * xyz per position (`heights[i] + lift`, meters above the ellipsoid), relative to `origin`. Without
 * `origin` the first position (at its height + lift) becomes the origin, written to `originOut`.
 */
export function toLocal(
  ellipsoid: Ellipsoid,
  lons: ArrayLike<number>,
  lats: ArrayLike<number>,
  heights: ArrayLike<number>,
  lift: number | ArrayLike<number>,
  originOut: Vector3,
  origin?: Vector3,
): Float32Array {
  const n = lons.length;
  const out = new Float32Array(n * 3);
  const liftAt = (i: number) => (typeof lift === 'number' ? lift : lift[i]);
  if (!origin) {
    if (n > 0) ellipsoid.cartographicToCartesian(lons[0] * DEG, lats[0] * DEG, heights[0] + liftAt(0), originOut);
    else originOut.set(0, 0, 0);
    origin = originOut;
  }
  for (let i = 0; i < n; i++) {
    ellipsoid.cartographicToCartesian(lons[i] * DEG, lats[i] * DEG, heights[i] + liftAt(i), _p);
    out[i * 3] = _p.x - origin.x;
    out[i * 3 + 1] = _p.y - origin.y;
    out[i * 3 + 2] = _p.z - origin.z;
  }
  return out;
}

/** Sets `target` to the linear value of a color times `intensity`. */
export function setLinearColor(target: Color, color: ColorRepresentation, intensity = 1): Color {
  return target.set(color).multiplyScalar(intensity);
}

/** Linear RGB of a color as a tuple. */
export function linearRgb(color: ColorRepresentation): [number, number, number] {
  const c = new Color(color);
  return [c.r, c.g, c.b];
}
