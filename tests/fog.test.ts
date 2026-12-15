import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import {
  extinctionAt,
  extinctionForVisibility,
  fogOpticalDepth,
  fogTransmittance,
  heightAlong,
  henyeyGreenstein4Pi,
  KOSCHMIEDER,
  meanDensity,
  visibilityForExtinction,
  type FogProfile,
} from '../src/core/fogMath';
import { AtmosphereFog, coveredSkyLight, FOG_DEFAULTS, resolveFogOptions, shAverage } from '../src/atmosphere/medium';
import { FOG_SSE_FACTOR, fogHiddenError } from '../src/globe/tileSelection';
import { combinedFalloff, FOG_ERROR_FALLOFF, fogFalloffDensity } from '../src/tiles3d/lodPolicy';

/** Optical depth by the midpoint rule along the straight segment (heights linear in t). */
function numericDepth(fog: FogProfile, h0: number, d: number, h1: number, steps = 20000): number {
  let sum = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) / steps;
    sum += extinctionAt(fog, h0 + (h1 - h0) * t);
  }
  return (sum * d) / steps;
}

describe('fog math (Koschmieder, closed-form height fog)', () => {
  it('converts visibility and extinction both ways', () => {
    expect(KOSCHMIEDER).toBeCloseTo(3.912, 3);
    expect(extinctionForVisibility(1000)).toBeCloseTo(3.912e-3, 6);
    expect(visibilityForExtinction(extinctionForVisibility(2500))).toBeCloseTo(2500, 6);
    expect(extinctionForVisibility(Infinity)).toBe(0);
    expect(extinctionForVisibility(0)).toBe(0);
    expect(visibilityForExtinction(0)).toBe(Infinity);
  });

  it('leaves 2 % at the visibility in a uniform fog', () => {
    const fog = { extinction: extinctionForVisibility(800), referenceHeight: 0, scaleHeight: Infinity };
    expect(fogTransmittance(fog, 50, 800, 50)).toBeCloseTo(0.02, 6);
  });

  it('matches a numerical integral of the exponential profile', () => {
    const fog = { extinction: 4e-3, referenceHeight: 100, scaleHeight: 300 };
    const cases: [number, number, number][] = [
      [120, 2000, 900], // looking up out of the layer
      [1500, 5000, 80], // looking down into it from above
      [100, 3000, 100], // level
      [-500, 800, -900], // below the reference height (density capped)
      [100, 400, 100.0001], // Δh → 0
    ];
    for (const [hc, d, he] of cases) {
      const exact = fogOpticalDepth(fog, hc, d, he);
      const numeric = numericDepth(fog, hc, d, he);
      expect(Math.abs(exact - numeric) / Math.max(numeric, 1e-9)).toBeLessThan(1e-4);
    }
  });

  it('is finite from orbit and toward the ground far below', () => {
    const fog = { extinction: 1e-2, referenceHeight: 0, scaleHeight: 200 };
    const tau = fogOpticalDepth(fog, 2e7, 2e7, 0);
    expect(Number.isFinite(tau)).toBe(true);
    // Vertical column from space: β·H (the closed form of ∫ β e^(−h/H) dh).
    expect(tau).toBeCloseTo(1e-2 * 200, 3);
    expect(fogOpticalDepth(fog, 0, 0, 0)).toBe(0);
    expect(fogOpticalDepth({ ...fog, extinction: 0 }, 0, 1000, 0)).toBe(0);
  });

  it('mean density is continuous where the ends meet', () => {
    const a = 0.3;
    expect(meanDensity(a, a + 1.0001e-3)).toBeCloseTo(meanDensity(a, a + 0.9999e-3), 6);
    expect(meanDensity(a, a)).toBeCloseTo(Math.exp(-a), 12);
  });

  it('a level ray climbs out of the fog with the earth curvature', () => {
    expect(heightAlong(10, 10_000, 0)).toBeCloseTo(10 + 1e8 / (2 * 6_378_137), 6);
    expect(heightAlong(10, 500, 500)).toBeCloseTo(510, 9);
  });

  it('Henyey-Greenstein × 4π is 1 for isotropic scattering and peaks forward', () => {
    expect(henyeyGreenstein4Pi(0.3, 0)).toBeCloseTo(1, 12);
    expect(henyeyGreenstein4Pi(1, 0.6)).toBeGreaterThan(henyeyGreenstein4Pi(-1, 0.6) * 20);
    // Normalized: the mean over the sphere is 1.
    let sum = 0;
    const n = 20000;
    for (let i = 0; i < n; i++) sum += henyeyGreenstein4Pi(-1 + (2 * (i + 0.5)) / n, 0.6);
    expect(sum / n).toBeCloseTo(1, 3);
  });
});

describe('viewer.fog options', () => {
  it('is off by default and clamps what it is given', () => {
    const fog = new AtmosphereFog();
    expect(fog.active).toBe(false);
    expect(fog.pictureExtinction).toBe(0);
    expect(fog.loadingExtinction).toBe(0);
    const o = resolveFogOptions({ visibility: -5, albedo: 3, anisotropy: 1, visualScale: 9, strength: -1, tint: [2, 0.5, -1] as unknown as [number, number, number] });
    expect(o.visibility).toBe(FOG_DEFAULTS.visibility);
    expect(o.albedo).toBe(1);
    expect(o.anisotropy).toBe(0.95);
    expect(o.visualScale).toBe(4);
    expect(o.strength).toBe(0);
    expect(o.tint).toEqual([1, 0.5, 0]);
  });

  it('keeps the loading on the physical visibility, the picture on the visual scale', () => {
    let changes = 0;
    const fog = new AtmosphereFog(() => changes++);
    fog.set({ visibility: 1000, visualScale: 0.5 });
    expect(changes).toBe(1);
    fog.set({ visibility: 1000 });
    expect(changes).toBe(1); // nothing changed
    expect(fog.active).toBe(true);
    expect(fog.pictureExtinction).toBeCloseTo(KOSCHMIEDER / 1000 / 2, 9);
    expect(fog.loadingExtinction).toBeCloseTo(KOSCHMIEDER / 1000, 9);
    expect(fog.pictureVisibility).toBeCloseTo(2000, 6);
    fog.set({ strength: 0 });
    expect(fog.active).toBe(false);
    expect(fog.loadingExtinction).toBe(0);
    expect(fog.get().tint).not.toBe(fog.get().tint); // copies
  });
});

describe('sky cover', () => {
  const sh: [number, number, number][] = Array.from({ length: 9 }, (_, i) => [0.1 * (i + 1), 0.2, 0.4 - 0.02 * i]);

  it('changes nothing without cover', () => {
    expect(coveredSkyLight(sh, 0, [1, 0.9, 0.8], 0.5)).toEqual(sh);
  });

  it('greys and flattens the sky light and adds the diffuse share of the sun', () => {
    const covered = coveredSkyLight(sh, 1, [1, 1, 1], 1);
    const [r, g, b] = covered[3];
    const [r0, g0, b0] = sh[3];
    // Greyer: the channels are closer together.
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThan(Math.max(r0, g0, b0) - Math.min(r0, g0, b0));
    // Flatter: a directional band is weaker.
    expect(Math.hypot(r, g, b)).toBeLessThan(Math.hypot(r0, g0, b0));
    // Brighter on average with the sun up (diffuse light from the cover), not with the sun down.
    expect(shAverage(covered)[1]).toBeGreaterThan(shAverage(coveredSkyLight(sh, 1, [1, 1, 1], -0.2))[1]);
    expect(sh[0]).toEqual([0.1, 0.2, 0.4]); // input untouched
  });
});

describe('loading behind the fog', () => {
  it('relaxes the globe error by what the fog hides', () => {
    expect(fogHiddenError(10, 5000, 0, 2)).toBe(10);
    const beta = extinctionForVisibility(1000);
    const far = fogHiddenError(10, 20_000, beta, 2);
    expect(far).toBeCloseTo(10 - FOG_SSE_FACTOR * 2, 6);
    const half = fogHiddenError(10, 500, beta, 2);
    expect(half).toBeGreaterThan(far);
    expect(half).toBeLessThan(10);
    // Close by, hardly anything.
    expect(fogHiddenError(10, 20, beta, 2)).toBeGreaterThan(9.9);
  });

  it('matches the tiles falloff to the fog at the visibility', () => {
    const v = 1500;
    const rho = fogFalloffDensity(extinctionForVisibility(v));
    expect(1 - Math.exp(-((v * rho) ** 2))).toBeCloseTo(0.98, 6);
    expect(fogFalloffDensity(0)).toBe(0);
    expect(combinedFalloff(1e-5, 0.5, 0)).toEqual({ density: 1e-5, falloff: 0.5 });
    const fog = combinedFalloff(1e-5, 0.5, extinctionForVisibility(v));
    expect(fog.density).toBeCloseTo(rho, 12);
    expect(fog.falloff).toBe(FOG_ERROR_FALLOFF);
  });
});

describe('fog CPU twin at a point', () => {
  it('is clear while no fog is bound', async () => {
    const { fogAtPoint } = await import('../src/atmosphere/medium');
    expect(fogAtPoint(new Vector3(100, 0, 0))).toEqual({ transmittance: 1, radiance: [0, 0, 0] });
  });
});
