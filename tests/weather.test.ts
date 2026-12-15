import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WEATHER,
  FOG_FADE_HEIGHTS,
  fogStrengthFor,
  isWeatherPreset,
  lerpWeather,
  mixVisibility,
  mixWind,
  resolveWeather,
  skyCoverFor,
  transitionProgress,
  weatherMix,
  weatherPreset,
  WEATHER_PRESETS,
} from '../src/weather/weatherState';
import {
  boxFade,
  heightFade,
  nearFade,
  particleCount,
  particleLight,
  particleOffset,
  PRECIPITATION_BOXES,
  PrecipitationMotion,
  relativeVelocity,
  streakLength,
  WIND_PERIOD,
  wrapToBox,
} from '../src/weather/precipitationMath';

describe('weather presets', () => {
  it('fill in every field with valid values', () => {
    for (const name of WEATHER_PRESETS) {
      const w = weatherPreset(name);
      expect(w.preset).toBe(name);
      expect(w.cloudCover).toBeGreaterThanOrEqual(0);
      expect(w.cloudCover).toBeLessThanOrEqual(1);
      expect(w.precipitation).toBeGreaterThanOrEqual(0);
      expect(w.precipitation).toBeLessThanOrEqual(1);
      expect(['rain', 'snow']).toContain(w.precipitationType);
      expect(w.visibility).toBeGreaterThan(0);
      expect(w.fogHeight).toBeGreaterThan(0);
      expect(w.fogTint).toHaveLength(3);
      expect(w.wind.speed).toBeGreaterThanOrEqual(0);
      expect(w.cloudThickness).toBeGreaterThanOrEqual(200);
      // Fresh objects: editing one does not change the table.
      w.fogTint[0] = 0;
      w.wind.speed = 99;
      expect(weatherPreset(name).wind.speed).not.toBe(99);
    }
    expect(isWeatherPreset('rain')).toBe(true);
    expect(isWeatherPreset('hail')).toBe(false);
  });

  it('rain and storm darken the sky, clear does not', () => {
    expect(skyCoverFor(weatherPreset('clear').cloudCover)).toBe(0);
    expect(skyCoverFor(weatherPreset('cloudy').cloudCover)).toBeLessThan(0.2);
    expect(skyCoverFor(weatherPreset('rain').cloudCover)).toBeGreaterThan(0.7);
    expect(skyCoverFor(weatherPreset('storm').cloudCover)).toBe(1);
  });
});

describe('resolveWeather', () => {
  it('applies the preset first, then the fields', () => {
    const w = resolveWeather({ preset: 'rain', visibility: 3000, wind: { heading: 400 } })!;
    expect(w.preset).toBe('rain');
    expect(w.visibility).toBe(3000);
    expect(w.precipitation).toBe(weatherPreset('rain').precipitation);
    expect(w.wind.heading).toBe(40);
    expect(w.wind.speed).toBe(weatherPreset('rain').wind.speed);
  });

  it('keeps the base for fields left out and drops invalid ones', () => {
    const base = resolveWeather({ preset: 'snow' })!;
    const w = resolveWeather({ precipitation: 2, cloudCover: Number.NaN, visibility: -1, fogTint: [1, 2] as unknown as [number, number, number] }, base)!;
    expect(w.precipitation).toBe(1);
    expect(w.cloudCover).toBe(base.cloudCover);
    expect(w.visibility).toBe(base.visibility);
    expect(w.fogTint).toEqual(base.fogTint);
    expect(w.precipitationType).toBe('snow');
    expect(resolveWeather({ visibility: Infinity })!.visibility).toBe(Infinity);
  });

  it('rejects unknown presets', () => {
    expect(resolveWeather({ preset: 'hail' as never })).toBeNull();
  });

  it('starts clear', () => {
    expect(DEFAULT_WEATHER.preset).toBe('clear');
    expect(DEFAULT_WEATHER.precipitation).toBe(0);
    expect(DEFAULT_WEATHER.visibility).toBe(Infinity);
  });
});

describe('weather transitions', () => {
  const clear = weatherMix(weatherPreset('clear'));
  const fog = weatherMix(weatherPreset('fog'));

  it('hits both ends exactly', () => {
    expect(lerpWeather(clear, fog, 0)).toEqual(clear);
    expect(lerpWeather(clear, fog, 1)).toEqual(fog);
    expect(transitionProgress(0, 8)).toBe(0);
    expect(transitionProgress(8, 8)).toBe(1);
    expect(transitionProgress(9, 8)).toBe(1);
    expect(transitionProgress(1, 0)).toBe(1);
  });

  it('thickens the fog monotonically from none to the target', () => {
    let last = Infinity;
    for (let i = 1; i <= 20; i++) {
      const v = mixVisibility(lerpWeather(clear, fog, transitionProgress(i, 20)));
      expect(v).toBeLessThanOrEqual(last);
      last = v;
    }
    expect(last).toBeCloseTo(weatherPreset('fog').visibility, 6);
    expect(mixVisibility(clear)).toBe(Infinity);
    // The fog's height is the target's from the start (no ramp of a fog that is not there yet).
    expect(lerpWeather(clear, fog, 0.3).invFogHeight).toBe(fog.invFogHeight);
  });

  it('turns the wind through calm, not round', () => {
    const east = weatherMix(resolveWeather({ wind: { speed: 10, heading: 90 } })!);
    const west = weatherMix(resolveWeather({ wind: { speed: 10, heading: 270 } })!);
    expect(mixWind(lerpWeather(east, west, 0.5)).speed).toBeCloseTo(0, 9);
    expect(mixWind(east).heading).toBeCloseTo(90, 9);
    const north = weatherMix(resolveWeather({ wind: { speed: 10, heading: 350 } })!);
    const ne = weatherMix(resolveWeather({ wind: { speed: 10, heading: 10 } })!);
    // Across north the short way: about 0°, not 180°.
    const mid = mixWind(lerpWeather(north, ne, 0.5)).heading;
    expect(Math.min(mid, 360 - mid)).toBeLessThan(1e-6);
  });

  it('crossfades rain into snow', () => {
    const rain = weatherMix(weatherPreset('rain'));
    const snow = weatherMix(weatherPreset('snow'));
    expect(lerpWeather(rain, snow, 0.25).snow).toBeCloseTo(0.25, 12);
  });
});

describe('fog fade with the camera height', () => {
  it('is full near the ground and gone from the globe view', () => {
    expect(fogStrengthFor(500)).toBe(1);
    expect(fogStrengthFor(FOG_FADE_HEIGHTS[0])).toBe(1);
    expect(fogStrengthFor(FOG_FADE_HEIGHTS[1])).toBe(0);
    expect(fogStrengthFor(1e7)).toBe(0);
    const mid = fogStrengthFor((FOG_FADE_HEIGHTS[0] + FOG_FADE_HEIGHTS[1]) / 2);
    expect(mid).toBeCloseTo(0.5, 9);
  });
});

describe('precipitation motion', () => {
  const W = 2 * PRECIPITATION_BOXES.rain.halfWidth;
  const H = 2 * PRECIPITATION_BOXES.rain.halfHeight;

  it('keeps particles fixed in the world while the camera moves', () => {
    const m = new PrecipitationMotion();
    const u = 0.37;
    const before = particleOffset(u, m.horizontalPhase('rain', 0, 0)[0], W);
    // The camera walks 3 m east: the particle is 3 m less east of it (no wrap here).
    m.moveCamera(3, 0, 0);
    const after = particleOffset(u, m.horizontalPhase('rain', 0, 0)[0], W);
    expect(after).toBeCloseTo(before - 3, 9);
    // Up 2 m: 2 m lower relative to the camera, for every speed class.
    const v0 = m.verticalPhase('rain', 0).map((p) => particleOffset(0.5, p, H));
    m.moveCamera(0, 0, 2);
    const v1 = m.verticalPhase('rain', 0).map((p) => particleOffset(0.5, p, H));
    for (let k = 0; k < 3; k++) expect(wrapToBox(v1[k] - (v0[k] - 2), H)).toBeCloseTo(0, 9);
  });

  it('moves the same over a second however it is split into frames', () => {
    const a = new PrecipitationMotion();
    const b = new PrecipitationMotion();
    for (let i = 0; i < 60; i++) a.step(1 / 60, 4, -3);
    for (let i = 0; i < 7; i++) b.step(1 / 7, 4, -3);
    expect(a.windEast).toBeCloseTo(b.windEast, 9);
    expect(a.windNorth).toBeCloseTo(b.windNorth, 9);
    for (let k = 0; k < 3; k++) expect(a.rainFall[k]).toBeCloseTo(b.rainFall[k], 9);
    // Paused or a broken frame: nothing moves.
    const c = new PrecipitationMotion();
    c.step(0, 10, 10);
    c.step(Number.NaN, 10, 10);
    expect(c.windEast).toBe(0);
  });

  it('changes the wind without moving any particle at that moment', () => {
    const m = new PrecipitationMotion();
    m.step(0.5, 6, 0);
    const before = m.horizontalPhase('rain', 0, 0);
    // A new wind changes only the velocity from now on.
    m.step(1e-9, -20, 15);
    const after = m.horizontalPhase('rain', 0, 0);
    expect(wrapToBox(after[0] - before[0], W)).toBeCloseTo(0, 6);
    expect(wrapToBox(after[1] - before[1], W)).toBeCloseTo(0, 6);
  });

  it('wraps the wind on a whole number of boxes of either kind (no jump)', () => {
    for (const kind of ['rain', 'snow'] as const) {
      const w = 2 * PRECIPITATION_BOXES[kind].halfWidth;
      expect(WIND_PERIOD % w).toBe(0);
    }
    const m = new PrecipitationMotion();
    // Just below the wrap, then across it: the phase moves by the step, not by the period.
    m.windEast = WIND_PERIOD - 0.25;
    const p0 = m.horizontalPhase('snow', 0, 0)[0];
    m.step(1, 0.5, 0);
    const p1 = m.horizontalPhase('snow', 0, 0)[0];
    expect(wrapToBox(p1 - p0 + 0.5, 2 * PRECIPITATION_BOXES.snow.halfWidth)).toBeCloseTo(0, 9);
  });

  it('offsets stay inside the box', () => {
    for (const u of [0, 0.25, 0.999]) {
      for (const phase of [0, 13.3, W - 1e-9]) {
        const o = particleOffset(u, phase, W);
        expect(o).toBeGreaterThanOrEqual(-W / 2);
        expect(o).toBeLessThan(W / 2);
      }
    }
  });
});

describe('precipitation appearance', () => {
  it('streaks follow the motion relative to the camera', () => {
    // Standing: the fall and the wind; driving into the rain makes the streaks longer and slanted toward the camera.
    expect(relativeVelocity(7, 2, 0, [0, 0, 0])).toEqual([2, 0, -7]);
    const driving = relativeVelocity(7, 0, 0, [0, 20, 0]);
    expect(driving).toEqual([0, -20, -7]);
    const speed = (v: number[]) => Math.hypot(v[0], v[1], v[2]);
    expect(streakLength(speed(driving), 0.05)).toBeGreaterThan(streakLength(7, 0.05));
    expect(streakLength(0, 0.05)).toBe(0.05);
  });

  it('fades toward the box, near the lens and above the cloud base', () => {
    const box = PRECIPITATION_BOXES.rain;
    expect(boxFade(0, 0, box)).toBe(1);
    expect(boxFade(box.halfWidth, 0, box)).toBe(0);
    expect(boxFade(0, box.halfHeight, box)).toBe(0);
    expect(nearFade(0.1)).toBe(0);
    expect(nearFade(5)).toBe(1);
    expect(heightFade(100, 800)).toBe(1);
    expect(heightFade(1600, 800)).toBe(0);
    expect(heightFade(1200, 800)).toBeCloseTo(0.5, 9);
    // A cloud base on the ground still leaves room to rain.
    expect(heightFade(200, 0)).toBe(1);
  });

  it('draws more particles for heavier rain within the budget', () => {
    expect(particleCount(0, 16_000)).toBe(0);
    expect(particleCount(1, 16_000)).toBe(16_000);
    expect(particleCount(0.25, 16_000)).toBe(8000);
    expect(particleCount(2, 16_000)).toBe(16_000);
  });

  it('dims and greys the particles under an overcast sky', () => {
    const sky = [0.2, 0.3, 0.5] as const;
    const sun = [3, 2.9, 2.7] as const;
    const clear = particleLight(sky, sun, 0.8, 0);
    const covered = particleLight(sky, sun, 0.8, 1);
    // No direct sun under full cover; the blue of the sky greyed.
    expect(covered.snow[2] / covered.snow[0]).toBeLessThan(clear.snow[2] / clear.snow[0]);
    expect(clear.snow[0]).toBeGreaterThan(0);
    // The sun below the horizon adds nothing.
    expect(particleLight(sky, sun, -0.2, 0).snow).toEqual(particleLight(sky, [0, 0, 0], 0.5, 0).snow);
  });
});
