/**
 * Rain and snow as numbers (M4.10): the volume of particles around the camera, how it moves, and
 * how it fades. Pure functions and a small integrator, no three.js, unit tested
 * (`tests/weather.test.ts`); the shaders in `Precipitation.ts` follow the same rules.
 *
 * The particles are fixed in the world, not to the camera: particle `i` has a random place `pᵢ`
 * in a box of size `L` that tiles space, moved by the integrated wind and fall `D(t)`. Seen from
 * the camera at `c`, its offset is `wrap(pᵢ·L + D(t) − c)` into the box centered on the camera,
 * so walking through rain passes drops instead of carrying them along. The CPU keeps
 * `(c − D(t)) mod L` in float64 (a "phase" per axis): the GPU adds it to `pᵢ` with `fract` and
 * never sees large numbers. The wind is integrated (Σ v·dt), so a change of wind changes the
 * motion from that moment without a jump, and the motion does not depend on the frame rate.
 */

/** Size of the particle volume around the camera (meters): half its width and half its height. */
export interface PrecipitationBox {
  halfWidth: number;
  halfHeight: number;
}

/** Particle volume of each kind: rain is seen farther (streaks), snow flakes are larger but slower. */
export const PRECIPITATION_BOXES: Readonly<Record<'rain' | 'snow', Readonly<PrecipitationBox>>> = {
  rain: { halfWidth: 22, halfHeight: 14 },
  snow: { halfWidth: 14, halfHeight: 9 },
};

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Period (m) the wind displacement is kept in: a common multiple of the box widths (whole meters), so wrapping it moves no particle. */
export const WIND_PERIOD = (() => {
  const a = 2 * PRECIPITATION_BOXES.rain.halfWidth;
  const b = 2 * PRECIPITATION_BOXES.snow.halfWidth;
  return (a * b) / gcd(a, b);
})();

/** Fall speed of each kind, m/s (raindrops of 1–2 mm, snow flakes); three speed classes per kind. */
export const FALL_SPEEDS: Readonly<Record<'rain' | 'snow', readonly [number, number, number]>> = {
  rain: [6.2, 7.4, 8.6],
  snow: [0.8, 1.1, 1.4],
};

/** Seconds of motion a streak shows (the eye's and a camera's exposure). */
export const STREAK_EXPOSURE = 1 / 45;

/** Positive remainder of `value` over `period`, in [0, period). */
export function wrapPeriod(value: number, period: number): number {
  const r = value % period;
  return r < 0 ? r + period : r;
}

/** The offset of a particle from the camera in the box centered on it: `wrap(base + phase…)` to [−L/2, L/2). */
export function wrapToBox(offset: number, size: number): number {
  return wrapPeriod(offset + size / 2, size) - size / 2;
}

/**
 * The motion of the precipitation: wind and fall integrated in float64, kept wrapped to the box
 * (so it never loses precision), plus the camera's place. `phase*` are what the shaders read.
 */
export class PrecipitationMotion {
  /** Integrated wind displacement east and north (m), wrapped to `WIND_PERIOD` (a whole number of boxes of either kind). */
  windEast = 0;
  windNorth = 0;
  /** Integrated fall (m, downward positive) of each speed class of rain and snow, wrapped to their box height. */
  readonly rainFall: [number, number, number] = [0, 0, 0];
  readonly snowFall: [number, number, number] = [0, 0, 0];
  /** Sway angle of the snow (radians, wrapped). */
  sway = 0;

  /** Advances by `dt` seconds with the wind (m/s toward east and north). `dt` ≤ 0 holds still. */
  step(dt: number, windEast: number, windNorth: number): void {
    if (!(dt > 0)) return;
    this.windEast = wrapPeriod(this.windEast + windEast * dt, WIND_PERIOD);
    this.windNorth = wrapPeriod(this.windNorth + windNorth * dt, WIND_PERIOD);
    const rh = 2 * PRECIPITATION_BOXES.rain.halfHeight;
    const sh = 2 * PRECIPITATION_BOXES.snow.halfHeight;
    for (let k = 0; k < 3; k++) {
      this.rainFall[k] = wrapPeriod(this.rainFall[k] + FALL_SPEEDS.rain[k] * dt, rh);
      this.snowFall[k] = wrapPeriod(this.snowFall[k] + FALL_SPEEDS.snow[k] * dt, sh);
    }
    this.sway = wrapPeriod(this.sway + SNOW_SWAY_RATE * dt, 2 * Math.PI);
  }

  /**
   * The camera moved (meters east, north and up in its own frame this frame). The particles stay
   * where they are in the world: the camera's place is folded into the same accumulators, so the
   * phases stay small numbers however far it goes.
   */
  moveCamera(east: number, north: number, up: number): void {
    if (!(Number.isFinite(east) && Number.isFinite(north) && Number.isFinite(up))) return;
    this.windEast = wrapPeriod(this.windEast - east, WIND_PERIOD);
    this.windNorth = wrapPeriod(this.windNorth - north, WIND_PERIOD);
    const rh = 2 * PRECIPITATION_BOXES.rain.halfHeight;
    const sh = 2 * PRECIPITATION_BOXES.snow.halfHeight;
    for (let k = 0; k < 3; k++) {
      this.rainFall[k] = wrapPeriod(this.rainFall[k] + up, rh);
      this.snowFall[k] = wrapPeriod(this.snowFall[k] + up, sh);
    }
  }

  /** Horizontal phase (m, in [0, box width)) of a kind for the camera meters east and north of the anchor: `(c − D) mod width`. */
  horizontalPhase(kind: 'rain' | 'snow', cameraEast: number, cameraNorth: number): [number, number] {
    const w = 2 * PRECIPITATION_BOXES[kind].halfWidth;
    return [wrapPeriod(cameraEast - this.windEast, w), wrapPeriod(cameraNorth - this.windNorth, w)];
  }

  /** Vertical phases (m) of the three speed classes for the camera `up` meters above the anchor: `(c + fall) mod height`. */
  verticalPhase(kind: 'rain' | 'snow', cameraUp: number): [number, number, number] {
    const h = 2 * PRECIPITATION_BOXES[kind].halfHeight;
    const f = kind === 'rain' ? this.rainFall : this.snowFall;
    return [wrapPeriod(cameraUp + f[0], h), wrapPeriod(cameraUp + f[1], h), wrapPeriod(cameraUp + f[2], h)];
  }
}

/** Radians per second of the snow's sway. */
export const SNOW_SWAY_RATE = 1.3;

/**
 * Offset of a particle from the camera (m, one axis) as the shader computes it: base `u` in
 * [0, 1), the phase of that axis, the box size. Particles at the same world place give the same
 * offset from any camera position (`c`), which is what makes them fixed in the world.
 */
export function particleOffset(u: number, phase: number, size: number): number {
  return wrapToBox(u * size - phase, size);
}

/** Velocity of the particles relative to the camera (m/s, east/north/up): fall and wind minus the camera's own motion. */
export function relativeVelocity(fallSpeed: number, windEast: number, windNorth: number, camera: readonly [number, number, number]): [number, number, number] {
  return [windEast - camera[0], windNorth - camera[1], -fallSpeed - camera[2]];
}

/** Length of a streak (m) for a relative speed: the motion over the exposure, at least the drop's own size. */
export function streakLength(relativeSpeed: number, size: number, exposure = STREAK_EXPOSURE): number {
  return Math.max(relativeSpeed * exposure, size);
}

/** Fade (0–1) of a particle at a horizontal distance and height offset from the camera: none in the middle, out toward the box's sides and top/bottom. */
export function boxFade(horizontal: number, vertical: number, box: Readonly<PrecipitationBox>): number {
  const h = 1 - smoothstep(0.6 * box.halfWidth, box.halfWidth, horizontal);
  const v = 1 - smoothstep(0.8 * box.halfHeight, box.halfHeight, Math.abs(vertical));
  return h * v;
}

/** Fade (0–1) of particles very close to the camera: a drop on the lens is a smear across the picture, not rain. */
export function nearFade(distance: number): number {
  return smoothstep(0.35, 1.6, distance);
}

/**
 * How much precipitation the camera is in (0–1) for its height above the ground and the cloud
 * base above the ground: all of it below the base, fading out to twice the base (the falling
 * rain is seen from inside or just above the cloud), none higher.
 */
export function heightFade(heightAboveGround: number, cloudBaseAboveGround: number): number {
  const base = Math.max(cloudBaseAboveGround, 300);
  return 1 - smoothstep(base, 2 * base, heightAboveGround);
}

/** Particles drawn for an intensity (0–1) and the tier's budget (`viewer.gpu.weather.particles`): denser rain is more drops. */
export function particleCount(intensity: number, budget: number): number {
  const k = Math.min(1, Math.max(0, intensity));
  // Light rain still shows: the count rises faster than the intensity at first.
  return Math.round(budget * Math.sqrt(k));
}

type Rgb = readonly [number, number, number];

/**
 * Radiance (linear RGB) of rain streaks and snow flakes under the light at the view: the sky's
 * average radiance, greyer and dimmer under a sky cover (as `viewer.skyCover` dims the scene),
 * and the direct sun, blocked by the cover. Rain refracts the sky (no diffuse sunlit side);
 * a flake is a small white diffuser that also lets light through (seen against the sky it is not darker than the sky).
 */
export function particleLight(skyAverage: Rgb, sunColor: Rgb, sunMu: number, cover: number): { rain: [number, number, number]; snow: [number, number, number] } {
  const c = Math.min(1, Math.max(0, cover));
  const luma = 0.2126 * skyAverage[0] + 0.7152 * skyAverage[1] + 0.0722 * skyAverage[2];
  const grey = 0.9 * c;
  const dim = 1 - 0.3 * c;
  const mu = Math.max(sunMu, 0);
  const sky = [0, 1, 2].map((i) => (skyAverage[i] + (luma - skyAverage[i]) * grey) * dim + 0.4 * c * mu * sunColor[i]);
  const direct = (1 - c) * Math.min(1, mu * 4);
  const rain = [0, 1, 2].map((i) => 1.1 * sky[i] + 0.08 * direct * sunColor[i]) as [number, number, number];
  const snow = [0, 1, 2].map((i) => 1.2 * (sky[i] + 0.2 * direct * sunColor[i])) as [number, number, number];
  return { rain, snow };
}

/** Rain and snow colors without real lighting (the imagery is shown as it is). */
export const UNLIT_PARTICLES: { rain: Rgb; snow: Rgb } = { rain: [0.62, 0.65, 0.68], snow: [0.88, 0.9, 0.92] };

/** Smoothstep as in GLSL. */
export function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
