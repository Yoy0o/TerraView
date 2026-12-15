/**
 * Rain and snow (M4.10): a post effect of the linear stage, after the volumetric clouds.
 *
 * - Near particles: one instanced quad per drop or flake in a box around the camera, fixed in the
 *   world (`precipitationMath.ts`: wrapped phases kept in float64 on the CPU, wind and fall
 *   integrated, the camera's own motion folded in). Each quad is a capsule stretched along the
 *   particle's velocity relative to the camera over a short exposure, at least a pixel wide (the
 *   alpha scaled down by the width it was widened by), faded toward the box's sides, near the lens,
 *   and behind the scene (its depth, compared per pixel). They are lit by the sky and the sun the
 *   viewer computed, and fogged with the viewer's fog (`fogAlong`). Drawn in a pass of their own
 *   into a target of the picture's size (premultiplied "over"), then laid over the scene in `build`.
 * - Far rain: two cylinders around the camera with streaks scrolling down them, drawn per pixel in
 *   `build` where the scene is farther than the cylinder: rain beyond the particles' box.
 *
 * Not in picking, shadows or transparency sorting: the particles are only in the effect's pass.
 * The weather kit (`WeatherKit`) feeds it every frame (`update`).
 */
import {
  BufferAttribute,
  ClampToEdgeWrapping,
  Color,
  CustomBlending,
  DoubleSide,
  HalfFloatType,
  InstancedBufferGeometry,
  LinearFilter,
  Matrix3,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  RGBAFormat,
  RenderTarget,
  Scene,
  Vector2,
  Vector3,
  type DepthTexture,
  type PerspectiveCamera,
} from 'three';
import {
  Fn,
  abs,
  atan,
  clamp,
  cos,
  cross,
  dot,
  float,
  floor,
  fract,
  hash,
  instanceIndex,
  length,
  max,
  min,
  normalize,
  perspectiveDepthToViewZ,
  positionGeometry,
  positionView,
  screenUV,
  select,
  sin,
  smoothstep,
  sqrt,
  texture,
  uniform,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { NodeMaterial, type WebGPURenderer } from 'three/webgpu';
import { fogAlong, type Ellipsoid, type PostEffect, type PostFrame, type PostInputs, type WeatherQuality } from 'terra-viewer';
import type { TSLNode } from './tsl';
import {
  FALL_SPEEDS,
  PRECIPITATION_BOXES,
  PrecipitationMotion,
  STREAK_EXPOSURE,
  particleCount,
  particleLight,
  UNLIT_PARTICLES,
} from './precipitationMath';

/** Drawn width of a raindrop's streak (m): wider than a real drop (1–2 mm) so it reads at a few meters. */
const RAIN_WIDTH = 0.004;
/** Shortest raindrop streak (m). */
const RAIN_MIN_LENGTH = 0.05;
/** Snow flake diameter (m), varied ±40 % per flake. */
const SNOW_SIZE = 0.018;
/** Least drawn width in pixels: thinner streaks shimmer. */
const RAIN_MIN_PIXELS = 1;
const SNOW_MIN_PIXELS = 1.6;
/** Opacity of a streak, a flake at full intensity. */
const RAIN_OPACITY = 0.55;
const SNOW_OPACITY = 0.9;
/** Sway of the flakes (m). */
const SWAY = 0.35;
/** Far rain: cylinder radii (m) and their opacity. */
const CURTAIN_RADII = [32, 75] as const;
const CURTAIN_OPACITY = [0.16, 0.12] as const;
/** Width of a streak's column on a cylinder (m), the vertical period of the streaks (m), and how high the cylinders reach (m). */
const CURTAIN_COLUMN = 0.3;
const CURTAIN_SEGMENT = 1.4;
const CURTAIN_HALF_HEIGHT = 60;
/** Streak segments per wrap of the fall phase (the box height of rain / `CURTAIN_SEGMENT`): the pattern repeats with it. */
const CURTAIN_PERIOD = Math.round((2 * PRECIPITATION_BOXES.rain.halfHeight) / CURTAIN_SEGMENT);
/** Camera speeds above this (m/s) are flights, not walking: streaks stay as if the camera stood. */
const MAX_CAMERA_SPEED = 60;
/** Seconds the camera velocity is smoothed over. */
const VELOCITY_LAG = 0.12;

function un(value: number | Vector2 | Vector3 | Matrix3 | Matrix4): TSLNode {
  return uniform(value as never) as TSLNode;
}

/** What the weather kit hands over each frame. */
export interface PrecipitationInput {
  /** Seconds since the last frame (camera velocity). */
  dt: number;
  /** Seconds the weather moved (0 while paused). */
  weatherDt: number;
  camera: PerspectiveCamera;
  /** 0–1. */
  intensity: number;
  /** Share of snow, 0–1. */
  snow: number;
  /** Wind near the ground, m/s toward east and north. */
  windEast: number;
  windNorth: number;
  /** Everything that hides the precipitation (indoors, height above the cloud base, no sky), 0–1. */
  fade: number;
  /** Light at the view; null in the unlit mode. */
  light: { skyAverage: readonly [number, number, number]; sunColor: readonly [number, number, number]; sunDirection: Vector3; cover: number } | null;
  /** Frames per second while falling. */
  frameRate: number;
}

const _east = new Vector3();
const _north = new Vector3();
const _up = new Vector3();
const _pos = new Vector3();
const _delta = new Vector3();
const _m = new Matrix4();
const _m3 = new Matrix3();

export class Precipitation implements PostEffect {
  readonly name = 'precipitation';
  readonly stage = 'linear' as const;
  /** After the volumetric clouds (-50): drops fall in front of them; before glow and the level transition. */
  readonly order = -40;
  readonly graphVersion = 0;

  private readonly u = {
    rainPhaseH: un(new Vector2()),
    snowPhaseH: un(new Vector2()),
    rainPhaseV: un(new Vector3()),
    snowPhaseV: un(new Vector3()),
    rainFall: un(new Vector3(...FALL_SPEEDS.rain)),
    snowFall: un(new Vector3(...FALL_SPEEDS.snow)),
    /** Wind minus the camera's velocity (m/s, the camera's east / north / up). */
    windRel: un(new Vector3()),
    snow: un(0),
    sway: un(0),
    alpha: un(0),
    pixelAngle: un(0.001),
    rainColor: un(new Vector3()),
    snowColor: un(new Vector3()),
    /** The camera's east / north / up frame → world (ECEF directions). */
    localToWorld: un(new Matrix3()),
    /** View space → the camera's east / north / up frame. */
    viewToLocal: un(new Matrix3()),
    invProjection: un(new Matrix4()),
    near: un(1),
    far: un(1e7),
    curtainPhase: un(0),
    curtainAlpha: un(0),
  };
  private readonly motion = new PrecipitationMotion();
  private readonly scene = new Scene();
  private readonly geometry = new InstancedBufferGeometry();
  private readonly material = new NodeMaterial();
  private readonly mesh: Mesh;
  private readonly depthNode: TSLNode;
  private readonly particlesNode: TSLNode;
  private target: RenderTarget;
  private width = 0;
  private height = 0;
  private count = 0;
  private alpha = 0;
  private rate = 0;
  private moving = false;
  private readonly lastCamera = new Vector3();
  private hasCamera = false;
  /** Smoothed camera velocity (m/s, world). */
  private readonly cameraVelocity = new Vector3();
  private readonly clearColor = new Color();
  private disposed = false;

  constructor(
    renderer: WebGPURenderer,
    private readonly ellipsoid: Ellipsoid,
    private readonly quality: WeatherQuality,
  ) {
    this.scene.matrixWorldAutoUpdate = false;
    this.target = this.createTarget(1, 1);
    this.depthNode = texture(this.target.texture);
    this.particlesNode = texture(this.target.texture);
    // A quad: corners at x, y = ±1 (x across the streak, y along it).
    this.geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, -1, 1, 0, 1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 2, 1, 3]);
    this.geometry.instanceCount = 0;
    this.buildMaterial(renderer.reversedDepthBuffer === true);
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    this.scene.add(this.mesh);
  }

  get active(): boolean {
    return !this.disposed && this.count > 0 && this.alpha > 0.002;
  }

  /** Frames per second while the drops move (0 while paused or not falling). */
  get frameRate(): number {
    return this.active && this.moving ? this.rate : 0;
  }

  get gpuBytes(): number {
    return this.width * this.height * 8;
  }

  /** Per frame, from the weather kit: where the camera is, how much falls, the wind and the light. */
  update(input: PrecipitationInput): void {
    const camera = input.camera;
    _pos.setFromMatrixPosition(camera.matrixWorld);
    this.ellipsoid.eastNorthUp(_pos, _east, _north, _up);
    // The camera's motion, folded into the phases (the drops stay where they are in the world).
    if (this.hasCamera) {
      _delta.subVectors(_pos, this.lastCamera);
      const moved = _delta.length();
      if (moved < 200) this.motion.moveCamera(_delta.dot(_east), _delta.dot(_north), _delta.dot(_up));
      if (input.dt > 0) {
        // A jump (a flight) is not a velocity: the streaks stay as for a camera standing still.
        const v = moved / input.dt > MAX_CAMERA_SPEED ? _delta.set(0, 0, 0) : _delta.divideScalar(input.dt);
        this.cameraVelocity.lerp(v, 1 - Math.exp(-input.dt / VELOCITY_LAG));
      }
    }
    this.lastCamera.copy(_pos);
    this.hasCamera = true;
    this.motion.step(input.weatherDt, input.windEast, input.windNorth);
    this.moving = input.weatherDt > 0;
    this.rate = input.frameRate;

    const u = this.u;
    const rainH = this.motion.horizontalPhase('rain', 0, 0);
    const snowH = this.motion.horizontalPhase('snow', 0, 0);
    u.rainPhaseH.value.set(rainH[0], rainH[1]);
    u.snowPhaseH.value.set(snowH[0], snowH[1]);
    u.rainPhaseV.value.set(...this.motion.verticalPhase('rain', 0));
    u.snowPhaseV.value.set(...this.motion.verticalPhase('snow', 0));
    u.curtainPhase.value = this.motion.rainFall[1];
    const cv = this.cameraVelocity;
    u.windRel.value.set(input.windEast - cv.dot(_east), input.windNorth - cv.dot(_north), -cv.dot(_up));
    u.snow.value = Math.min(1, Math.max(0, input.snow));
    u.sway.value = this.motion.sway;
    (u.localToWorld.value as Matrix3).set(_east.x, _north.x, _up.x, _east.y, _north.y, _up.y, _east.z, _north.z, _up.z);
    const colors = input.light ? particleLight(input.light.skyAverage, input.light.sunColor, input.light.sunDirection.dot(_up), input.light.cover) : UNLIT_PARTICLES;
    u.rainColor.value.set(...colors.rain);
    u.snowColor.value.set(...colors.snow);

    this.alpha = Math.min(1, Math.max(0, input.fade)) * (input.intensity > 0 ? 1 : 0);
    u.alpha.value = this.alpha;
    u.curtainAlpha.value = this.alpha * Math.min(1, input.intensity * 1.5) * (1 - u.snow.value);
    this.count = this.alpha > 0 ? particleCount(input.intensity, this.quality.particles) : 0;
    this.geometry.instanceCount = this.count;
    // The particles' frame: the camera's east / north / up, at the camera (float64 matrices on the CPU).
    this.mesh.matrixWorld.copy(_m.makeBasis(_east, _north, _up).setPosition(_pos));
  }

  prepare(frame: PostFrame): void {
    const r = frame.renderer;
    const cam = frame.camera;
    const u = this.u;
    this.ensureTarget(frame.width, frame.height);
    this.depthNode.value = frame.depthTexture as DepthTexture;
    u.near.value = cam.near;
    u.far.value = cam.far;
    u.pixelAngle.value = (2 * Math.tan((cam.fov * Math.PI) / 360)) / Math.max(1, frame.height);
    (u.invProjection.value as Matrix4).copy(cam.projectionMatrixInverse);
    // View → local: (world → local) · (view → world).
    const toLocal = _m3.copy(u.localToWorld.value as Matrix3).transpose();
    (u.viewToLocal.value as Matrix3).setFromMatrix4(cam.matrixWorld).premultiply(toLocal);

    const prevTarget = r.getRenderTarget();
    const prevMRT = r.getMRT();
    const clearColor = r.getClearColor(this.clearColor);
    const clearAlpha = r.getClearAlpha();
    r.setMRT(null);
    try {
      r.setClearColor(0x000000, 0);
      r.setRenderTarget(this.target);
      r.render(this.scene, cam);
    } finally {
      r.setClearColor(clearColor, clearAlpha);
      r.setRenderTarget(prevTarget);
      r.setMRT(prevMRT);
    }
  }

  build(input: TSLNode, inputs: PostInputs): TSLNode {
    const u = this.u;
    const particles = this.particlesNode;
    const sceneDepth = inputs.sceneDepth;
    return Fn(() => {
      const color = input.rgb.toVar();
      // Far rain on the cylinders, where the scene is farther away.
      const ndc = vec2(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2)));
      const p: TSLNode = u.invProjection.mul(vec4(ndc, 0.5, 1));
      const view: TSLNode = normalize(p.xyz.div(p.w));
      const local: TSLNode = normalize(u.viewToLocal.mul(view));
      const world = normalize(u.localToWorld.mul(local));
      const viewZ = perspectiveDepthToViewZ(sceneDepth.sample(screenUV).x, u.near, u.far);
      const sceneDistance = viewZ.div(min(view.z, -1e-4));
      const h = length(local.xy).max(1e-3);
      const azimuth = atan(local.y, local.x);
      const tangentWind = dot(u.windRel.xy, vec2(sin(azimuth).negate(), cos(azimuth)));
      const slope = tangentWind.div(u.rainFall.y);
      CURTAIN_RADII.forEach((radius, k) => {
        const t = float(radius).div(h);
        const z = local.z.mul(t);
        const columns = Math.round((2 * Math.PI * radius) / CURTAIN_COLUMN);
        // Slanted by the wind across the line of sight.
        const coord = azimuth.div(2 * Math.PI).mul(columns).add(z.mul(slope).div(CURTAIN_COLUMN));
        const column = floor(coord);
        const f = fract(coord);
        const seed = column.add(columns + 7919 * (k + 1));
        const x0 = hash(seed).mul(0.6).add(0.2);
        const lineWidth = u.pixelAngle.mul(t).mul(0.9).div(CURTAIN_COLUMN);
        const across = float(1).sub(smoothstep(0, lineWidth.max(1e-4), abs(f.sub(x0))));
        const v = z.add(u.curtainPhase.mul(k === 0 ? 1 : FALL_SPEEDS.rain[2] / FALL_SPEEDS.rain[1])).div(CURTAIN_SEGMENT).add(hash(seed.add(3)).mul(CURTAIN_PERIOD));
        const segment = floor(v);
        // Periodic in the segment index with the fall phase's wrap: no pop when it wraps.
        const s = segment.sub(floor(segment.div(CURTAIN_PERIOD)).mul(CURTAIN_PERIOD));
        const present = select(hash(seed.mul(CURTAIN_PERIOD).add(s).add(100_000)).lessThan(0.55), float(1), float(0));
        const g = fract(v);
        const along = smoothstep(0, 0.06, g).mul(float(1).sub(smoothstep(0.22, 0.4, g)));
        const heightFade = float(1).sub(smoothstep(CURTAIN_HALF_HEIGHT * 0.6, CURTAIN_HALF_HEIGHT, abs(z)));
        const visible = select(t.lessThan(sceneDistance).and(h.greaterThan(0.05)), float(1), float(0));
        const a = across.mul(along).mul(present).mul(heightFade).mul(visible).mul(u.curtainAlpha).mul(CURTAIN_OPACITY[k]);
        const fog = fogAlong(world, t);
        const c = u.rainColor.mul(fog.transmittance).add(fog.radiance.mul(fog.transmittance.oneMinus()));
        color.assign(color.mul(a.oneMinus()).add(c.mul(a)));
      });
      // Near particles (premultiplied).
      const near = particles.sample(screenUV);
      return vec4(color.mul(near.a.oneMinus()).add(near.rgb), input.a);
    })();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.target.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.count = 0;
  }

  // ---------------------------------------------------------------------------

  private createTarget(width: number, height: number): RenderTarget {
    const rt = new RenderTarget(width, height, {
      type: HalfFloatType,
      format: RGBAFormat,
      depthBuffer: false,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      generateMipmaps: false,
    });
    rt.texture.name = 'precipitation';
    return rt;
  }

  /** A new target when the picture's size changes (a bound target must not be resized, AGENTS.md §7). */
  private ensureTarget(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.width = width;
    this.height = height;
    this.target.dispose();
    this.target = this.createTarget(width, height);
    this.particlesNode.value = this.target.texture;
  }

  private buildMaterial(reversedDepth: boolean): void {
    const u = this.u;
    const vAcross = varyingProperty('float', 'vPrecipAcross') as TSLNode;
    const vAlong = varyingProperty('float', 'vPrecipAlong') as TSLNode;
    const vHalfLength = varyingProperty('float', 'vPrecipHalfLength') as TSLNode;
    const vHalfWidth = varyingProperty('float', 'vPrecipHalfWidth') as TSLNode;
    const vAlpha = varyingProperty('float', 'vPrecipAlpha') as TSLNode;
    const vColor = varyingProperty('vec3', 'vPrecipColor') as TSLNode;
    const rainBox = PRECIPITATION_BOXES.rain;
    const snowBox = PRECIPITATION_BOXES.snow;

    const position = Fn(() => {
      const i = instanceIndex.mul(8);
      const r = (k: number): TSLNode => hash(i.add(k));
      const isSnow = r(5).lessThan(u.snow);
      const cls = r(4).mul(3);
      const pick = (v: TSLNode): TSLNode => select(cls.lessThan(1), v.x, select(cls.lessThan(2), v.y, v.z));
      const width = select(isSnow, float(2 * snowBox.halfWidth), float(2 * rainBox.halfWidth));
      const height = select(isSnow, float(2 * snowBox.halfHeight), float(2 * rainBox.halfHeight));
      const phaseH: TSLNode = select(isSnow, u.snowPhaseH, u.rainPhaseH);
      const phaseV = pick(select(isSnow, u.snowPhaseV, u.rainPhaseV));
      const fall = pick(select(isSnow, u.snowFall, u.rainFall));
      // The particle's offset from the camera, wrapped into the box around it (precipitationMath.particleOffset).
      const p = vec3(
        fract(r(0).sub(phaseH.x.div(width)).add(0.5)).sub(0.5).mul(width),
        fract(r(1).sub(phaseH.y.div(width)).add(0.5)).sub(0.5).mul(width),
        fract(r(2).sub(phaseV.div(height)).add(0.5)).sub(0.5).mul(height),
      ).toVar();
      const sway = vec2(sin(u.sway.add(r(3).mul(2 * Math.PI))), sin(u.sway.mul(2).add(r(6).mul(2 * Math.PI)))).mul(SWAY);
      p.assign(vec3(p.xy.add(select(isSnow, sway, vec2(0))), p.z));

      const distance = length(p).max(1e-3);
      const toParticle = p.div(distance);
      const velocity = vec3(u.windRel.x, u.windRel.y, u.windRel.z.sub(fall));
      const speed = length(velocity).max(1e-4);
      const dir = velocity.div(speed);
      const size = select(isSnow, r(3).mul(0.8).add(0.6).mul(SNOW_SIZE), float(RAIN_WIDTH));
      // Flakes tumble and drift: a shorter smear than the straight fall of a drop.
      const streak = max(speed.mul(select(isSnow, float(STREAK_EXPOSURE * 0.4), float(STREAK_EXPOSURE))), select(isSnow, size, float(RAIN_MIN_LENGTH)));
      // The streak as seen: its part across the line of sight.
      const across = dir.sub(toParticle.mul(dot(dir, toParticle)));
      const acrossLength = length(across);
      const helper = select(abs(toParticle.z).lessThan(0.9), vec3(0, 0, 1), vec3(1, 0, 0));
      const axis = select(acrossLength.greaterThan(1e-3), across.div(acrossLength.max(1e-6)), normalize(cross(toParticle, helper)));
      const side = normalize(cross(axis, toParticle));
      const pixel = distance.mul(u.pixelAngle);
      const drawn = max(size, pixel.mul(select(isSnow, float(SNOW_MIN_PIXELS), float(RAIN_MIN_PIXELS))));
      const halfWidth = drawn.mul(0.5);
      const halfLength = acrossLength.mul(streak).mul(0.5);
      const reach = halfLength.add(halfWidth);
      const corner = positionGeometry.xy;
      vAcross.assign(corner.x);
      vAlong.assign(corner.y.mul(reach));
      vHalfLength.assign(halfLength);
      vHalfWidth.assign(halfWidth);

      // Fades: the box's sides and top, the lens, the width the particle was widened by, a flake smeared by motion.
      const halfBoxWidth = width.mul(0.5);
      const halfBoxHeight = height.mul(0.5);
      const boxFade = float(1)
        .sub(smoothstep(halfBoxWidth.mul(0.6), halfBoxWidth, length(p.xy)))
        .mul(float(1).sub(smoothstep(halfBoxHeight.mul(0.8), halfBoxHeight, abs(p.z))));
      const nearFade = smoothstep(0.35, 1.6, distance);
      const coverage: TSLNode = size.div(drawn);
      const smear = select(isSnow, sqrt(min(float(1), drawn.div(halfLength.mul(2).add(drawn)))), float(1));
      const opacity = select(isSnow, float(SNOW_OPACITY), float(RAIN_OPACITY));
      const fades: TSLNode = boxFade.mul(nearFade);
      vAlpha.assign(fades.mul(coverage).mul(smear).mul(opacity).mul(u.alpha));

      // Lit as the kit computed, then the viewer's fog between the camera and the particle.
      const lit = select(isSnow, u.snowColor, u.rainColor);
      const fog = fogAlong(normalize(u.localToWorld.mul(toParticle)), distance);
      vColor.assign(lit.mul(fog.transmittance).add(fog.radiance.mul(fog.transmittance.oneMinus())));
      return p.add(axis.mul(vAlong)).add(side.mul(corner.x.mul(halfWidth)));
    })();

    const fragment = Fn(() => {
      // A capsule: distance to the streak's segment, in half widths.
      const along = max(abs(vAlong).sub(vHalfLength), 0);
      const d = sqrt(vAcross.mul(vHalfWidth).pow2().add(along.pow2())).div(vHalfWidth.max(1e-6));
      const shape = float(1).sub(smoothstep(0.35, 1, d));
      // Behind the scene: gone (softly over 30 cm, no hard line where a drop meets a wall).
      const depth = this.depthNode.sample(screenUV).x;
      const sky = reversedDepth ? depth.lessThanEqual(0) : depth.greaterThanEqual(1);
      const sceneDistance = select(sky, float(1e9), perspectiveDepthToViewZ(depth, u.near, u.far).negate());
      const front = clamp(sceneDistance.sub(positionView.z.negate()).div(0.3), 0, 1);
      const a = vAlpha.mul(shape).mul(front);
      return vec4(vColor.mul(a), a);
    })();

    const m = this.material;
    m.name = 'precipitation';
    m.positionNode = position;
    m.fragmentNode = fragment;
    m.transparent = true;
    m.depthTest = false;
    m.depthWrite = false;
    m.side = DoubleSide;
    m.blending = CustomBlending;
    m.blendSrc = OneFactor;
    m.blendDst = OneMinusSrcAlphaFactor;
    m.blendSrcAlpha = OneFactor;
    m.blendDstAlpha = OneMinusSrcAlphaFactor;
  }
}
