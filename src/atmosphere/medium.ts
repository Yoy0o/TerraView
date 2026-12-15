/**
 * Participating medium and sky cover (M4.10): weather-agnostic environment hooks of the main
 * entry, driven by a weather module (`terra-viewer/weather`) or by the host.
 *
 * - **Fog** (`viewer.fog`, class `AtmosphereFog`): a medium whose extinction falls off
 *   exponentially above a reference height, integrated in closed form between the camera and
 *   each point (`core/fogMath`, the CPU twin). It dims and veils everything that has the aerial
 *   perspective (buildings, devices, 3D Tiles), the globe tiles, the sky and stars, and the
 *   volumetric clouds through `fogAlong`; splat layers get it per layer from the CPU. Its light
 *   is the viewer's: sky light plus sunlight with a Henyey-Greenstein phase, both from the
 *   atmosphere lighting (a neutral grey in the unlit "map" mode).
 * - **Sky cover** (`viewer.skyCover`, 0–1): an overcast sky without drawing clouds. The direct
 *   sun gives way to diffuse light, the sky and the haze turn grey.
 *
 * Off by default (no visibility, no cover): one uniform branch per shader, no extra cost, and
 * the picture is the same as without the hooks. The uniforms are module-level and shared by the
 * viewers on a page: each viewer writes its own before it renders (`bindMedium`, docs/api.md §4).
 */
import { Vector2, Vector3 } from 'three';
import { abs, dot, exp, float, floor, fract, If, length, max, mix, mod, normalize, pow, renderGroup, select, sin, uniform, vec2, vec3 } from 'three/tsl';
import { extinctionForVisibility, FOG_EARTH_RADIUS, FOG_MAX_DEPTH, fogOpticalDepth, heightAlong, henyeyGreenstein4Pi, visibilityForExtinction } from '../core/fogMath';
import type { TSLNode } from '../core/tsl';
import type { Vec3 } from './atmosphereModel';

// -----------------------------------------------------------------------------
// Options

/** Settings of the viewer's fog (`viewer.fog.set`). Every field has a default; out-of-range values are clamped. */
export interface FogOptions {
  /**
   * Meteorological visibility at `height`, meters: the distance at which a black target's contrast
   * falls to 2 % (Koschmieder). `Infinity` (default) turns the fog off.
   */
  visibility: number;
  /** Height above the ellipsoid the visibility holds at, meters (default 0); the fog thins out above it. */
  height: number;
  /** Meters per e-fold of the density above `height` (default 400); `Infinity` for a uniform medium without a top. */
  scaleHeight: number;
  /**
   * Share of the extinction that scatters light instead of absorbing it, 0–1 (default 0.9).
   * Lower values give grey haze and smog instead of a bright white fog.
   */
  albedo: number;
  /** Henyey-Greenstein asymmetry, 0–0.95 (default 0.6): the glow around the sun when looking toward it. */
  anisotropy: number;
  /** Color the scattered light is multiplied by, linear RGB 0–1 (default white; yellowish for smog). */
  tint: readonly [number, number, number];
  /**
   * Multiplier of the fog's density in the picture only, 0–4 (default 1): lighter or denser
   * looking fog without changing what the loading treats as invisible (which follows `visibility`).
   */
  visualScale: number;
  /** Overall strength, 0–1 (default 1): fades the fog in and out, picture and loading alike. */
  strength: number;
  /**
   * Height variation of the fog layer, meters (default 0): the reference height rises and falls
   * by up to this much over a two-octave noise, so valleys fill and ridges stand out.
   */
  undulation: number;
  /** Horizontal size of the undulation's features, meters (default 2000). */
  undulationScale: number;
  /** Offset of the undulation pattern, meters east and north (default [0, 0]): advance it with the wind. */
  drift: readonly [number, number];
}

/** Defaults of `FogOptions` (fog off). */
export const FOG_DEFAULTS: Readonly<FogOptions> = Object.freeze({
  visibility: Infinity,
  height: 0,
  scaleHeight: 400,
  albedo: 0.9,
  anisotropy: 0.6,
  tint: [1, 1, 1] as const,
  visualScale: 1,
  strength: 1,
  undulation: 0,
  undulationScale: 2000,
  drift: [0, 0] as const,
});

function clampNumber(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || Number.isNaN(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** Options with every field valid: unknown or invalid values keep `base`'s. */
export function resolveFogOptions(options: Partial<FogOptions>, base: Readonly<FogOptions> = FOG_DEFAULTS): FogOptions {
  const tint = Array.isArray(options.tint) && options.tint.length === 3 ? options.tint : base.tint;
  const drift = Array.isArray(options.drift) && options.drift.length === 2 ? options.drift : base.drift;
  const visibility = typeof options.visibility === 'number' && options.visibility > 0 ? options.visibility : base.visibility;
  const scaleHeight = typeof options.scaleHeight === 'number' && options.scaleHeight > 0 ? options.scaleHeight : base.scaleHeight;
  return {
    visibility: Math.max(visibility, 1),
    height: clampNumber(options.height, -1000, 100_000, base.height),
    scaleHeight: Math.max(scaleHeight, 1),
    albedo: clampNumber(options.albedo, 0, 1, base.albedo),
    anisotropy: clampNumber(options.anisotropy, 0, 0.95, base.anisotropy),
    tint: [clampNumber(tint[0], 0, 1, 1), clampNumber(tint[1], 0, 1, 1), clampNumber(tint[2], 0, 1, 1)],
    visualScale: clampNumber(options.visualScale, 0, 4, base.visualScale),
    strength: clampNumber(options.strength, 0, 1, base.strength),
    undulation: clampNumber(options.undulation, 0, 10_000, base.undulation),
    undulationScale: clampNumber(options.undulationScale, 10, 100_000, base.undulationScale),
    drift: [Number.isFinite(drift[0]) ? drift[0] : 0, Number.isFinite(drift[1]) ? drift[1] : 0],
  };
}

function sameOptions(a: FogOptions, b: FogOptions): boolean {
  return (
    a.visibility === b.visibility &&
    a.height === b.height &&
    a.scaleHeight === b.scaleHeight &&
    a.albedo === b.albedo &&
    a.anisotropy === b.anisotropy &&
    a.tint[0] === b.tint[0] &&
    a.tint[1] === b.tint[1] &&
    a.tint[2] === b.tint[2] &&
    a.visualScale === b.visualScale &&
    a.strength === b.strength &&
    a.undulation === b.undulation &&
    a.undulationScale === b.undulationScale &&
    a.drift[0] === b.drift[0] &&
    a.drift[1] === b.drift[1]
  );
}

/**
 * @advanced The viewer's fog (`viewer.fog`, M4.10): a participating medium for weather such as
 * fog, mist and haze. Off until a finite `visibility` is set. A weather module drives it every
 * frame during a transition; `set` only notifies the viewer when something changed.
 */
export class AtmosphereFog {
  private options: FogOptions = resolveFogOptions({});

  constructor(private readonly changed: () => void = () => {}) {}

  /** Changes the given fields; the rest keep their values. */
  set(options: Partial<FogOptions>): void {
    const next = resolveFogOptions(options, this.options);
    if (sameOptions(next, this.options)) return;
    this.options = next;
    this.changed();
  }

  /** The settings in effect (a copy). */
  get(): FogOptions {
    return { ...this.options, tint: [...this.options.tint], drift: [...this.options.drift] };
  }

  /** Whether the fog shows in the picture. */
  get active(): boolean {
    const o = this.options;
    return Number.isFinite(o.visibility) && o.strength > 0 && o.visualScale > 0;
  }

  /** Extinction at the reference height for the picture, 1/m (visibility, visual scale and strength). */
  get pictureExtinction(): number {
    const o = this.options;
    return this.active ? extinctionForVisibility(o.visibility) * o.visualScale * o.strength : 0;
  }

  /**
   * Extinction at the reference height for the loading, 1/m: the physical visibility and the
   * strength, not the visual scale (a host lightening the fog for looks must not make distant
   * tiles load at full detail).
   */
  get loadingExtinction(): number {
    const o = this.options;
    return Number.isFinite(o.visibility) && o.strength > 0 ? extinctionForVisibility(o.visibility) * o.strength : 0;
  }

  /** Visibility in the picture at the reference height, meters (Infinity when off). */
  get pictureVisibility(): number {
    return visibilityForExtinction(this.pictureExtinction);
  }
}

// -----------------------------------------------------------------------------
// Shared uniforms and nodes

/** A uniform of the render group (written once per render), typed loosely like the rest of the TSL nodes. */
function shared(value: number | Vector2 | Vector3): TSLNode {
  return uniform(value as number).setGroup(renderGroup);
}

/** Fog and sky cover uniforms, written by each viewer before it renders. */
const M = {
  /** 1 while this viewer has fog. */
  fogOn: shared(0),
  /** Picture extinction at the reference height, 1/m. */
  extinction: shared(0),
  referenceHeight: shared(0),
  /** 1 / scale height (0: uniform medium). */
  invScaleHeight: shared(0),
  /** Camera height above the ellipsoid, meters (float64 on the CPU). */
  cameraHeight: shared(0),
  /** Local vertical at the camera (geodetic normal). */
  cameraUp: shared(new Vector3(0, 0, 1)),
  /** Isotropic part of the fog's light (sky light and multiple scattering), linear RGB. */
  ambient: shared(new Vector3()),
  /** Single-scattered sunlight before the phase function, linear RGB (0 in the unlit mode). */
  sunScatter: shared(new Vector3()),
  /** Sun direction (ECEF unit) for the phase. */
  sunDirection: shared(new Vector3(1, 0, 0)),
  anisotropy: shared(0.6),
  /** Undulation amplitude (m, 0: off), 1 / feature size, the camera's place in the pattern and its axes. */
  noiseAmplitude: shared(0),
  noiseFrequency: shared(1 / 2000),
  noiseOrigin: shared(new Vector2()),
  noiseEast: shared(new Vector3(1, 0, 0)),
  noiseNorth: shared(new Vector3(0, 1, 0)),
  /** Sky cover, 0–1. */
  cover: shared(0),
};

/**
 * @advanced Uniforms of the fog and the sky cover, written by each viewer before it renders
 * (docs/api.md §4). Read them in your own nodes; do not write them.
 */
export const mediumUniforms: Readonly<typeof M> = M;

/** Cells per period of the undulation's hash (the pattern repeats every this many features). */
const NOISE_PERIOD = 256;
/** Distance (m) a sky ray is followed through the fog: beyond any low fog layer's reach along the horizon. */
const SKY_FOG_DISTANCE = 150_000;

function hash2(cell: TSLNode): TSLNode {
  const p: TSLNode = mod(cell, NOISE_PERIOD);
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453));
}

/** Value noise in [−1, 1], period `NOISE_PERIOD` cells. */
function valueNoise(p: TSLNode): TSLNode {
  const i: TSLNode = floor(p);
  const f: TSLNode = fract(p);
  const s: TSLNode = f.mul(f).mul(f.mul(-2).add(3));
  const a = hash2(i);
  const b = hash2(i.add(vec2(1, 0)));
  const c = hash2(i.add(vec2(0, 1)));
  const d = hash2(i.add(vec2(1, 1)));
  return mix(mix(a, b, s.x), mix(c, d, s.x), s.y).mul(2).sub(1);
}

/**
 * Optical depth of the picture's fog from the camera to the point `d` (camera-relative world
 * vector, meters). The twin of `fogOpticalDepth` (core/fogMath): the end height is the tangent
 * plane plus the curvature; `undulate` shifts the reference height by the noise at the point.
 */
function fogDepthTo(d: TSLNode, undulate: boolean): TSLNode {
  const dist = length(d);
  const up = dot(d, M.cameraUp);
  const horizontal2 = max(dist.mul(dist).sub(up.mul(up)), 0);
  const endHeight = M.cameraHeight.add(up).add(horizontal2.mul(0.5 / FOG_EARTH_RADIUS));
  const h0 = float(M.referenceHeight).toVar();
  if (undulate) {
    If(M.noiseAmplitude.greaterThan(0), () => {
      const q = M.noiseOrigin.add(vec2(dot(d, M.noiseEast), dot(d, M.noiseNorth))).mul(M.noiseFrequency);
      const n = valueNoise(q).mul(0.65).add(valueNoise(q.mul(2)).mul(0.35));
      h0.addAssign(n.mul(M.noiseAmplitude));
    });
  }
  const a = max(M.cameraHeight.sub(h0).mul(M.invScaleHeight), -FOG_MAX_DEPTH);
  const b = max(endHeight.sub(h0).mul(M.invScaleHeight), -FOG_MAX_DEPTH);
  const diff = b.sub(a);
  const mean = select(abs(diff).lessThan(1e-3), exp(a.add(b).mul(-0.5)), exp(a.negate()).sub(exp(b.negate())).div(diff));
  return M.extinction.mul(dist).mul(mean);
}

/** Light the fog scatters toward the camera along the unit direction `dir`. */
function fogRadiance(dir: TSLNode): TSLNode {
  const g = M.anisotropy;
  const cosTheta = dot(dir, M.sunDirection);
  const phase = g.mul(g).oneMinus().div(pow(max(g.mul(g).add(1).sub(g.mul(cosTheta).mul(2)), 1e-4), 1.5));
  return M.ambient.add(M.sunScatter.mul(phase));
}

/**
 * @advanced The fog between the camera and the point `distance` meters along the world direction
 * `dir` (unit), for what has no fragment position of its own (the volumetric clouds' march):
 * `color × transmittance + radiance × (1 − transmittance)`. Call it inside an `Fn`; when the
 * viewer has no fog the transmittance is 1 and the radiance 0.
 */
export function fogAlong(dir: TSLNode, distance: TSLNode): { transmittance: TSLNode; radiance: TSLNode } {
  const transmittance = float(1).toVar();
  const radiance = vec3(0).toVar();
  If(M.fogOn.greaterThan(0.5), () => {
    transmittance.assign(exp(fogDepthTo(dir.mul(distance), false).negate()));
    radiance.assign(fogRadiance(dir));
  });
  return { transmittance, radiance };
}

/**
 * Applies the fog to a color seen at the camera-relative world vector `d` (meters), with the
 * undulation. Call it inside an `Fn`.
 */
export function applyFog(rgb: TSLNode, d: TSLNode): TSLNode {
  const out = vec3(rgb).toVar();
  If(M.fogOn.greaterThan(0.5), () => {
    const T = exp(fogDepthTo(d, true).negate());
    out.assign(out.mul(T).add(fogRadiance(normalize(d)).mul(T.oneMinus())));
  });
  return out;
}

/** The fog over the sky along the unit world direction `dir` (followed `SKY_FOG_DISTANCE`). Call it inside an `Fn`. */
export function applySkyFog(rgb: TSLNode, dir: TSLNode): TSLNode {
  const out = vec3(rgb).toVar();
  If(M.fogOn.greaterThan(0.5), () => {
    const T = exp(fogDepthTo(dir.mul(SKY_FOG_DISTANCE), false).negate());
    out.assign(out.mul(T).add(fogRadiance(dir).mul(T.oneMinus())));
  });
  return out;
}

/** Share of the direct sun the sky cover lets through (1 − cover). */
export function directSunFactor(): TSLNode {
  return M.cover.oneMinus();
}

/**
 * Sky light under the cover: colors turn grey (luminance kept) and somewhat darker. For the
 * sky, its haze on the ground and the aerial perspective.
 */
export function overcast(rgb: TSLNode): TSLNode {
  const luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  return mix(rgb, vec3(luma), M.cover.mul(0.9)).mul(M.cover.mul(-0.3).add(1));
}

/**
 * Diffuse light the cover gives back on a surface with the sun's transmittance `sunT` at sun
 * zenith cosine `sunMu`: clouds scatter part of the direct sun they block (irradiance relative to
 * the direct sun on a level surface).
 */
export function coverDiffuse(sunT: TSLNode, sunMu: TSLNode): TSLNode {
  return sunT.mul(max(sunMu, 0)).mul(M.cover.mul(COVER_DIFFUSE));
}

/** Share of the blocked direct sun that comes back as diffuse light under a full cover (see `coverDiffuse`). */
export const COVER_DIFFUSE = 0.4;

// -----------------------------------------------------------------------------
// Per viewer

/** What a viewer binds before it renders. */
export interface MediumBinding {
  fog: AtmosphereFog;
  cover: number;
  /** Camera height above the ellipsoid (m) and the local vertical there. */
  cameraHeight: number;
  cameraUp: Vector3;
  /** The camera's place in the undulation's frame: meters east and north of the frame's anchor, and its axes. */
  noise: { east: Vector3; north: Vector3; x: number; y: number };
  /** Sun direction (ECEF unit), and the light at the view while lighting is on (null: the unlit mode). */
  sunDirection: Vector3;
  light: { sunColor: Vec3; skyAverage: Vec3; sunMu: number } | null;
}

/** Fog color in the unlit mode (imagery shown as-is): a light, slightly cool grey. */
const UNLIT_FOG: Vec3 = [0.74, 0.77, 0.8];
/** Isotropic share of the sunlight in dense fog (multiple scattering), relative to a level white surface. */
const MULTIPLE_SCATTERING = 0.45;

/** Writes a viewer's fog and sky cover into the shared uniforms. */
export function bindMedium(b: MediumBinding): void {
  const o = b.fog.get();
  const extinction = b.fog.pictureExtinction;
  M.cover.value = Math.min(1, Math.max(0, b.cover));
  if (!(extinction > 0)) {
    M.fogOn.value = 0;
    return;
  }
  M.fogOn.value = 1;
  M.extinction.value = extinction;
  M.referenceHeight.value = o.height;
  M.invScaleHeight.value = Number.isFinite(o.scaleHeight) ? 1 / o.scaleHeight : 0;
  M.cameraHeight.value = b.cameraHeight;
  (M.cameraUp.value as Vector3).copy(b.cameraUp);
  M.anisotropy.value = o.anisotropy;
  (M.sunDirection.value as Vector3).copy(b.sunDirection);
  const amb = M.ambient.value as Vector3;
  const sun = M.sunScatter.value as Vector3;
  const t = o.tint;
  if (b.light) {
    const direct = 1 - M.cover.value;
    const mu = Math.max(b.light.sunMu, 0);
    const c = b.light.sunColor;
    const s = b.light.skyAverage;
    // Sky light (under the cover: greyer, with the diffuse share of the blocked sun, `coveredSkyLight`) plus the sunlight scattered many times.
    const multi = MULTIPLE_SCATTERING * direct * mu;
    amb.set(o.albedo * t[0] * (s[0] + c[0] * multi), o.albedo * t[1] * (s[1] + c[1] * multi), o.albedo * t[2] * (s[2] + c[2] * multi));
    // Single scattering of the direct sun: albedo · E · p / 4π with E = π · sunColor (the phase node is 4π·HG).
    const k = (o.albedo * direct) / 4;
    sun.set(k * t[0] * c[0], k * t[1] * c[1], k * t[2] * c[2]);
  } else {
    const k = 0.55 + 0.45 * o.albedo;
    amb.set(k * t[0] * UNLIT_FOG[0], k * t[1] * UNLIT_FOG[1], k * t[2] * UNLIT_FOG[2]);
    sun.set(0, 0, 0);
  }
  M.noiseAmplitude.value = o.undulation;
  M.noiseFrequency.value = 1 / o.undulationScale;
  // The camera's place in the pattern, wrapped to its period in float64 (the shader adds small offsets).
  const period = NOISE_PERIOD * o.undulationScale;
  const wrap = (v: number) => ((v % period) + period) % period;
  (M.noiseOrigin.value as Vector2).set(wrap(b.noise.x + o.drift[0]), wrap(b.noise.y + o.drift[1]));
  (M.noiseEast.value as Vector3).copy(b.noise.east);
  (M.noiseNorth.value as Vector3).copy(b.noise.north);
}

/** The sky light's average radiance from order-2 SH coefficients (three.js `LightProbe` order): c₀ · Y₀₀. */
export function shAverage(sh: readonly (readonly [number, number, number])[]): Vec3 {
  const y00 = 0.282095;
  return [sh[0][0] * y00, sh[0][1] * y00, sh[0][2] * y00];
}

/**
 * Sky light (order-2 SH, three.js `LightProbe` order) under a sky cover: greyer like the
 * `overcast` node, the directional bands flattened (an overcast sky lights from everywhere), and
 * the diffuse share of the blocked sun added (`coverDiffuse`). A new array; `sh` is not changed.
 */
export function coveredSkyLight(sh: readonly (readonly [number, number, number])[], cover: number, sunColor: readonly [number, number, number], sunMu: number): Vec3[] {
  const c = Math.min(1, Math.max(0, cover));
  const grey = 0.9 * c;
  const dim = 1 - 0.3 * c;
  const out = sh.map((rgb, i): Vec3 => {
    const luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    const flat = i === 0 ? 1 : 1 - 0.6 * c;
    return [(rgb[0] + (luma - rgb[0]) * grey) * dim * flat, (rgb[1] + (luma - rgb[1]) * grey) * dim * flat, (rgb[2] + (luma - rgb[2]) * grey) * dim * flat];
  });
  const k = (COVER_DIFFUSE * c * Math.max(sunMu, 0)) / 0.282095;
  out[0] = [out[0][0] + k * sunColor[0], out[0][1] + k * sunColor[1], out[0][2] + k * sunColor[2]];
  return out;
}

/**
 * The bound fog (the viewer that bound last, this frame) at the camera-relative world vector `d`
 * (meters), on the CPU: the twin of `applyFog` without the undulation, for what has no fragment
 * position (splat layers, per layer).
 */
export function fogAtPoint(d: Vector3): { transmittance: number; radiance: [number, number, number] } {
  if (!(M.fogOn.value > 0.5)) return { transmittance: 1, radiance: [0, 0, 0] };
  const dist = d.length();
  const up = d.dot(M.cameraUp.value as Vector3);
  const tau = fogOpticalDepth(
    { extinction: M.extinction.value, referenceHeight: M.referenceHeight.value, scaleHeight: M.invScaleHeight.value > 0 ? 1 / M.invScaleHeight.value : Infinity },
    M.cameraHeight.value,
    dist,
    heightAlong(M.cameraHeight.value, dist, up),
  );
  const cos = dist > 0 ? d.dot(M.sunDirection.value as Vector3) / dist : 1;
  const phase = henyeyGreenstein4Pi(cos, M.anisotropy.value);
  const a = M.ambient.value as Vector3;
  const s = M.sunScatter.value as Vector3;
  return { transmittance: Math.exp(-tau), radiance: [a.x + s.x * phase, a.y + s.y * phase, a.z + s.z * phase] };
}
