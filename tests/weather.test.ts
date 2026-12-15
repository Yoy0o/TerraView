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
