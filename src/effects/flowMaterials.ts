/**
 * Materials of the walls and lines of the effects kit. Both add light (additive blending, no depth
 * write, tested against the scene depth), so they glow over what is behind them, stack without
 * sorting, and bloom with `EffectKit.bloom` when bright. Both are clipped to the local scene's
 * region (`regionMaskNode`).
 *
 * Every layer owns one material with uniforms of its own (a handful of layers per view); the
 * animation phase is computed on the CPU (`cyclePhase`), so the shaders never see the clock.
 *
 * Lines are strips extruded to a width in pixels in the vertex shader: every vertex comes twice
 * (side ±1) with its neighbors, the three are projected, and the vertex moves along the screen
 * normal of the line. A vertex behind the camera is first moved to the near plane along its
 * segment (so lines that pass the camera, like a road under the viewer, do not flip).
 */
import { AdditiveBlending, Color, DoubleSide, Vector2, Vector4 } from 'three';
import { abs, attribute, cameraNear, cameraProjectionMatrix, clamp, float, floor, Fn, max, mix, modelViewMatrix, normalize, positionGeometry, pow, screenSize, select, smoothstep, step, uniform, uv, varying, vec2, vec4 } from 'three/tsl';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { regionMaskNode } from 'terra-viewer';
import type { TSLNode } from './tsl';

/** `x` wrapped into [0, span). */
function wrapNode(x: TSLNode, span: TSLNode): TSLNode {
  return x.sub(floor(x.div(span)).mul(span));
}

/** 1 at d = 0 fading to 0 at d = width (squared), 0 for d < 0: the band behind a moving front. */
function bandNode(d: TSLNode, width: TSLNode): TSLNode {
  const k: TSLNode = clamp(float(1).sub(d.div(max(width, 1e-6))), 0, 1);
  return k.mul(k).mul(step(0, d));
}

function additive(m: MeshBasicNodeMaterial): void {
  m.transparent = true;
  m.blending = AdditiveBlending;
  m.depthWrite = false;
  m.depthTest = true;
  m.toneMapped = true;
  m.fog = false;
  m.maskNode = regionMaskNode();
}

export const WALL_PATTERNS = ['rise', 'flow', 'glow'] as const;
/**
 * Look of a wall: `rise`, bands moving up (an electronic fence); `flow`, a bright band running
 * along the wall; `glow`, the gradient alone (still).
 */
export type WallPattern = (typeof WALL_PATTERNS)[number];

/** Uniforms of a wall material, written by its layer. */
export interface WallUniforms {
  /** Linear color × intensity. */
  readonly color: { value: Color };
  /** (pattern 0 rise / 1 flow / 2 glow, phase 0..1, bands (rise) or spacing in meters (flow), unused). */
  readonly params: { value: Vector4 };
}

/**
 * A wall: uv = (meters along the path, 0 at the bottom .. 1 at the top). Brightest at the
 * bottom, a thin line along the top edge, and the pattern on the way up.
 */
export function createWallMaterial(): { material: MeshBasicNodeMaterial; uniforms: WallUniforms } {
  const color = uniform(new Color());
  const params = uniform(new Vector4(0, 0, 3, 0));
  const p: TSLNode = params;
  const m = new MeshBasicNodeMaterial();
  m.name = 'tv-effects-wall';
  m.side = DoubleSide;
  additive(m);
  m.colorNode = Fn(() => {
    const along: TSLNode = uv().x;
    const v: TSLNode = uv().y;
    const gradient: TSLNode = pow(float(1).sub(v), 1.6);
    const top: TSLNode = smoothstep(0.955, 0.995, v).mul(0.8);
    const rise: TSLNode = bandNode(wrapNode(p.y.sub(v.mul(p.z)), float(1)), float(0.55));
    const flow: TSLNode = bandNode(wrapNode(p.y.mul(p.z).sub(along), p.z), p.z.mul(0.4));
    const pattern: TSLNode = select(p.x.lessThan(0.5), rise, select(p.x.lessThan(1.5), flow, float(0)));
    const value: TSLNode = gradient.mul(0.55).add(pattern.mul(mix(float(0.35), float(1), gradient))).add(top);
    return vec4((color as TSLNode).mul(value), 1);
  })();
  return { material: m, uniforms: { color, params } };
}

/** Uniforms of a line material, written by its layer. */
export interface LineUniforms {
  /** Linear multiplier of the vertex colors (intensity). */
  readonly intensity: { value: number };
  /** Line width in device pixels. */
  readonly width: { value: number };
  /**
   * (mode 0 comet / 1 dashes, phase or shift, trail, base): comet (fly lines) — phase 0..1 of the
   * cycle, trail as a share of the line; dashes (flow lines) — shift in meters (0..spacing), trail
   * in meters, and `spacing` in `extra.x`.
   */
  readonly params: { value: Vector4 };
  readonly extra: { value: Vector2 };
}

/** Moves `a` (view space) to the near plane along a → b when it is behind it and b is not. */
function toNear(a: TSLNode, b: TSLNode): TSLNode {
  const limit: TSLNode = cameraNear.negate().mul(1.0001);
  const t: TSLNode = clamp(limit.sub(a.z).div(b.z.sub(a.z)), 0, 1);
  return select(a.z.greaterThan(limit).and(b.z.lessThanEqual(limit)), mix(a, b, t), a);
}

/**
 * Lines as screen-space strips (layout of `stripArrays`): `prev`, `next`, `side`, `line`
 * (along, length, phase), `color`.
 */
export function createLineMaterial(): { material: MeshBasicNodeMaterial; uniforms: LineUniforms } {
  const intensity = uniform(1);
  const width = uniform(2);
  const params = uniform(new Vector4(0, 0, 0.3, 0.15));
  const extra = uniform(new Vector2(100, 0));
  const p: TSLNode = params;
  const m = new MeshBasicNodeMaterial();
  m.name = 'tv-effects-line';
  m.side = DoubleSide;
  additive(m);

  const side: TSLNode = attribute('side', 'float');
  m.vertexNode = Fn(() => {
    const mv: TSLNode = modelViewMatrix;
    const here0: TSLNode = mv.mul(vec4(positionGeometry, 1)).xyz;
    const prev0: TSLNode = mv.mul(vec4(attribute('prev', 'vec3'), 1)).xyz;
    const next0: TSLNode = mv.mul(vec4(attribute('next', 'vec3'), 1)).xyz;
    // Behind the camera: move to the near plane toward the neighbor in front.
    const here1: TSLNode = toNear(here0, prev0);
    const here: TSLNode = toNear(here1, next0);
    const prev: TSLNode = toNear(prev0, here);
    const next: TSLNode = toNear(next0, here);
    const proj: TSLNode = cameraProjectionMatrix;
    const c: TSLNode = proj.mul(vec4(here, 1)).toVar();
    const cp: TSLNode = proj.mul(vec4(prev, 1));
    const cn: TSLNode = proj.mul(vec4(next, 1));
    const half: TSLNode = vec2(screenSize).mul(0.5);
    const s: TSLNode = c.xy.div(c.w).mul(half);
    const sp: TSLNode = cp.xy.div(cp.w).mul(half);
    const sn: TSLNode = cn.xy.div(cn.w).mul(half);
    const d0: TSLNode = s.sub(sp);
    const d1: TSLNode = sn.sub(s);
    const l0: TSLNode = d0.length();
    const l1: TSLNode = d1.length();
    const t0: TSLNode = select(l0.greaterThan(1e-4), d0.div(max(l0, 1e-4)), vec2(0));
    const t1: TSLNode = select(l1.greaterThan(1e-4), d1.div(max(l1, 1e-4)), vec2(0));
    const sum: TSLNode = t0.add(t1);
    const dir: TSLNode = select(sum.length().greaterThan(1e-4), normalize(sum), vec2(1, 0));
    const normal: TSLNode = vec2(dir.y.negate(), dir.x);
    const offset: TSLNode = normal.mul(side).mul(width).mul(0.5).div(half);
    c.assign(vec4(c.xy.add(offset.mul(c.w)), c.zw));
    return c;
  })();

  const vSide: TSLNode = varying(side, 'v_tvLineSide');
  const line: TSLNode = varying(attribute('line', 'vec3'), 'v_tvLine');
  const color: TSLNode = varying(attribute('color', 'vec3'), 'v_tvLineColor');
  m.colorNode = Fn(() => {
    const along: TSLNode = line.x;
    const length: TSLNode = max(line.y, 1e-3);
    // Comet: the head runs from start to end (fly lines).
    const t: TSLNode = along.div(length);
    const phase: TSLNode = wrapNode(p.y.add(line.z), float(1));
    const head: TSLNode = phase.mul(float(1).add(p.z));
    const dc: TSLNode = head.sub(t);
    const comet: TSLNode = pow(clamp(float(1).sub(dc.div(max(p.z, 1e-4))), 0, 1), 1.5).mul(step(0, dc));
    // Dashes: fronts every `spacing` meters moving forward (flow lines).
    const spacing: TSLNode = max(extra.x, 1e-3);
    const dd: TSLNode = wrapNode(p.y.add(line.z.mul(spacing)).sub(along), spacing);
    const dash: TSLNode = pow(clamp(float(1).sub(dd.div(max(p.z, 1e-4))), 0, 1), 1.5);
    const moving: TSLNode = select(p.x.lessThan(0.5), comet, dash);
    const value: TSLNode = p.w.add(moving.mul(float(1).sub(p.w)));
    // Soft edges across the width.
    const edge: TSLNode = float(1).sub(smoothstep(0.55, 1, abs(vSide)));
    return vec4(color.mul(intensity).mul(value).mul(edge), 1);
  })();
  return { material: m, uniforms: { intensity, width, params, extra } };
}
