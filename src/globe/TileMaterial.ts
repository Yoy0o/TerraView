import { DataTexture, SRGBColorSpace, Texture, Vector4 } from 'three';
import { MeshBasicNodeMaterial, NodeMaterialInstance } from 'three/webgpu';
import {
  attribute,
  cameraWorldMatrix,
  clamp,
  dot,
  float,
  Fn,
  If,
  log2,
  materialReference,
  max,
  mix,
  modelWorldMatrix,
  normalize,
  normalLocal,
  positionGeometry,
  positionView,
  renderGroup,
  select,
  smoothstep,
  uniform,
  uv,
  varyingProperty,
  vec3,
  vec4,
} from 'three/tsl';
import { atmosphereUniforms as U, integrateScattering, sunTransmittanceAt, toAtmosphereSpace } from '../atmosphere/AtmosphereNodes';
import { applyFog, coverDiffuse, directSunFactor, overcast } from '../atmosphere/medium';
import type { TSLNode } from '../core/tsl';
import { sunShadowFactor } from '../lighting/SunShadows';
import { regionMaskNode } from '../region/regionMask';

/**
 * Globe tile material: an instance of one shared node material (r187
 * `NodeMaterialInstance`); per-tile values are plain properties read through
 * `materialReference`.
 */
export interface TileMaterial extends NodeMaterialInstance {
  /** Debug wireframe; call `refreshTileMaterials()` after changing it. */
  wireframe: boolean;
  imageryMap: Texture;
  /** (offsetU, offsetV, scaleU, scaleV) into `imageryMap` (magnified ancestor fallback). */
  imageryTransform: Vector4;
  /**
   * Previous imagery while cross-fading (a magnified ancestor or the
   * placeholder). Equal to `imageryMap` with `fade = 1` when not fading.
   */
  fadeMap: Texture;
  fadeTransform: Vector4;
  /**
   * 0 = show `fadeMap`, 1 = show `imageryMap`. While fading, `imageryMap` is
   * also sampled with a mip bias that falls from the level gap between the
   * two pictures to 0 (`FADE_MAX_MIP_BIAS`), so it sharpens as it fades in.
   */
  fade: number;
  /** Transparent overlay drawn over the imagery (rasterized vector layers). */
  overlayMap: Texture;
  overlayTransform: Vector4;
  tileLevel: number;
  /**
   * Geometry morph, 0..1: each vertex is drawn `(1 - morph) * morphDelta`
   * meters below its height along the ellipsoid normal, so a new mesh can
   * start out as the surface that was on screen before. 1 = the mesh as built.
   */
  morph: number;
}

/** Per-vertex attribute holding the morph offsets (meters); every tile geometry must have it. */
export const MORPH_ATTRIBUTE = 'morphDelta';

/** a² / b² of WGS84: scales ECEF z so the gradient of the ellipsoid gives the geodetic normal. */
const WGS84_A2_OVER_B2 = 1.006739496742276;

/** 1x1 fully transparent texture used when a tile has no overlay. */
export const EMPTY_OVERLAY = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
EMPTY_OVERLAY.colorSpace = SRGBColorSpace;
EMPTY_OVERLAY.needsUpdate = true;

/** Debug switches of the tile shader (tile borders, level tint), shared by every viewer on the page. @advanced */
export const tileDebugUniforms = {
  showTileBorders: uniform(0).setGroup(renderGroup),
  levelTint: uniform(0).setGroup(renderGroup),
};

interface SharedNodes {
  /** The node material every tile material is an instance of; never drawn itself. */
  base: MeshBasicNodeMaterial;
  /**
   * Same graph plus the local scene clip mask (`regionMaskNode`), for tiles that cross the
   * boundary of a local scene region. A separate base keeps early depth testing for all
   * other tiles: a mask means discard.
   */
  clipped: MeshBasicNodeMaterial;
}

let shared: SharedNodes | null = null;

/**
 * `materialReference` to a texture property that gets a texture binding of
 * its own. three merges uniform nodes with the same hash into one binding,
 * and a texture node's hash is the uuid of the texture it holds when the
 * shader is built (`TextureNode.getUniformHash`). Tile materials start out
 * with `imageryMap === fadeMap`, so the shared tile shader used to sample one
 * texture through both: every cross-fade blended the old picture with a
 * shrunken copy of it (tile-sized ghost copies), then snapped to the new one.
 */
function textureReference(property: string, bias: TSLNode | null = null): TSLNode {
  const ref: TSLNode = materialReference(property, 'texture');
  // ReferenceNode creates its texture node lazily; give it a hash of its own (and the mip bias,
  // which TSL has no context hook for).
  const setNodeType = ref.setNodeType.bind(ref);
  ref.setNodeType = (type: string) => {
    setNodeType(type);
    ref.node.getUniformHash = () => `globeTile.${property}`;
    if (bias) ref.node.biasNode = bias;
  };
  return ref;
}

/**
 * Largest mip bias (levels) a cross-fade starts the new imagery with
 * (docs/agents/tile-loading.md §2, cross-fades). The bias is the level gap
 * between the old and the new picture, so a tile fading from its parent's
 * picture starts one mip level blurrier: the two layers blended mid-fade then
 * show about the same detail instead of a sharp image over a soft copy of
 * itself (ghosting, most visible on labels in the imagery).
 */
export const FADE_MAX_MIP_BIAS = 4;
const placeholder = new Texture();
placeholder.flipY = false;

/**
 * Node material shared by every tile material (see `createTileMaterial`):
 * three.js builds the shader once and reuses one GPU pipeline; per-tile
 * inputs (imagery texture, UV transform, level) are instance properties
 * fetched with `materialReference`, which gives each draw its own bind group
 * on both WebGPU and WebGL 2.
 */
let morphedPosition: TSLNode | null = null;

/**
 * Tile vertex position after the geometry morph (no atmosphere work): the
 * geometry part of the tile `positionNode`. Other passes that must draw
 * tiles exactly where they appear (the GPU pick buffer) use it as their
 * `positionNode`; `morph` is read from the drawing material, so such a
 * material carries the tile's `morph` value (`TILE_GEOMETRY_PROPERTIES`).
 */
export function tileMorphPositionNode(): TSLNode {
  if (morphedPosition) return morphedPosition;
  const morph: TSLNode = materialReference('morph', 'float');
  const morphDelta: TSLNode = attribute(MORPH_ATTRIBUTE, 'float');
  morphedPosition = Fn(() => {
    // Meshes are translated only (RTC), so the ECEF normal is also the local one. float32 ECEF is
    // plenty for a direction; offsets are tens to hundreds of meters.
    const ecef = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz;
    const up = normalize(ecef.mul(vec3(1, 1, WGS84_A2_OVER_B2)));
    return positionGeometry.sub(up.mul(morphDelta.mul(float(1).sub(morph))));
  })();
  return morphedPosition;
}

/** Tile material properties the geometry (`tileMorphPositionNode`) depends on. */
export const TILE_GEOMETRY_PROPERTIES = ['morph'] as const;

/** Whether a material is a globe tile material. */
export function isTileMaterial(m: unknown): m is TileMaterial {
  const base = (m as NodeMaterialInstance | null)?.nodeMaterial;
  return !!shared && (base === shared.base || base === shared.clipped);
}

/** Whether a tile material clips to the local scene region. */
export function isClippedTileMaterial(m: TileMaterial): boolean {
  return !!shared && m.nodeMaterial === shared.clipped;
}

function sharedNodes(): SharedNodes {
  if (shared) return shared;

  const imageryTransform: TSLNode = materialReference('imageryTransform', 'vec4');
  const tileLevel: TSLNode = materialReference('tileLevel', 'float');

  const vInscatter = varyingProperty('vec3', 'vInscatter');
  const vTransmittance = varyingProperty('vec3', 'vTransmittance');
  const vSunTransmittance = varyingProperty('vec3', 'vSunTransmittance');
  const vSunMu = varyingProperty('float', 'vSunMu');

  // Vertex stage: geometry morph, then per-vertex aerial perspective (cheap and smooth enough at tile resolution).
  const positionNode = Fn(() => {
    const position = (tileMorphPositionNode() as TSLNode).toVar();

    vInscatter.assign(vec3(0));
    vTransmittance.assign(vec3(1));
    vSunTransmittance.assign(vec3(1));
    vSunMu.assign(1);

    If(U.atmosphereEnabled.greaterThan(0.5).or(U.lightingEnabled.greaterThan(0.5)), () => {
      const worldPos = modelWorldMatrix.mul(vec4(position, 1)).xyz;
      const pKm = toAtmosphereSpace(worldPos);
      const camKm = U.cameraPositionKm;
      const toVertex = pKm.sub(camKm);
      const dist = toVertex.length();
      const rd = toVertex.div(max(dist, 1e-6));

      If(U.atmosphereEnabled.greaterThan(0.5), () => {
        const scattering = integrateScattering(camKm, rd, dist, U.sunDirection, 10, null);
        vInscatter.assign(scattering.inscatter);
        vTransmittance.assign(scattering.transmittance);
      });

      const sun = sunTransmittanceAt(pKm, U.lightDirection);
      vSunTransmittance.assign(sun.transmittance);
      vSunMu.assign(sun.mu);
    });

    return position;
  })();

  const fadeTransform: TSLNode = materialReference('fadeTransform', 'vec4');
  const fade: TSLNode = materialReference('fade', 'float');
  // Level gap between the old picture and the new one: their UV scales differ by 2^gap (an
  // ancestor shown magnified covers the tile with a smaller part of its texture). The new picture
  // starts that many mip levels blurrier and sharpens as `fade` reaches 1 (no bias when not fading).
  // Under magnification (texels larger than pixels) a bias changes little: it never blurs past what the
  // old picture shows.
  const levelGap = clamp(log2(imageryTransform.z.div(fadeTransform.z)), 0, FADE_MAX_MIP_BIAS);
  const imageryBias = float(1).sub(fade).mul(levelGap);

  const imageryUV = uv().mul(imageryTransform.zw).add(imageryTransform.xy);
  const imagery: TSLNode = textureReference('imageryMap', imageryBias).context({ getUV: () => imageryUV });
  // Cross-fade source. Sampled unconditionally (texture fetches must stay in uniform
  // control flow); when not fading it is the same texels as `imagery`, so it is ~free.
  // Its binding must stay separate from `imagery`'s even then (see `textureReference`).
  const fadeUV = uv().mul(fadeTransform.zw).add(fadeTransform.xy);
  const previous: TSLNode = textureReference('fadeMap').context({ getUV: () => fadeUV });
  const overlayTransform: TSLNode = materialReference('overlayTransform', 'vec4');
  const overlayUV = uv().mul(overlayTransform.zw).add(overlayTransform.xy);
  const overlay: TSLNode = textureReference('overlayMap').context({ getUV: () => overlayUV });

  const colorNode = Fn(() => {
    const albedo = vec3(mix(previous.rgb, imagery.rgb, fade)).toVar();
    // Draped overlays (vectors) sit on the ground, so they are lit and hazed like it.
    albedo.assign(mix(albedo, overlay.rgb, overlay.a));

    // Debug overlays.
    If(tileDebugUniforms.levelTint.greaterThan(0.5), () => {
      const hue = tileLevel.mul(0.61803398875).fract().mul(6.2831853);
      const tint = vec3(hue.cos(), hue.add(2.094).cos(), hue.add(4.188).cos()).mul(0.5).add(0.5);
      albedo.assign(mix(albedo, tint, 0.45));
    });
    If(tileDebugUniforms.showTileBorders.greaterThan(0.5), () => {
      const e = uv();
      const edge = e.x.min(e.y).min(float(1).sub(e.x)).min(float(1).sub(e.y));
      albedo.assign(select(edge.lessThan(0.006), vec3(1, 0.85, 0.2), albedo));
    });

    // Sun lighting (optional): direct sun attenuated by the atmosphere (and shaded by buildings, M3.9) + sky ambient.
    // A sky cover (weather, medium.ts) turns part of the direct sun into diffuse light.
    const n = normalize(normalLocal);
    const ndl = dot(n, U.lightDirection);
    const direct = vSunTransmittance.mul(max(ndl, 0)).mul(sunShadowFactor()).mul(directSunFactor());
    const skyAmbient = overcast(vec3(0.09, 0.11, 0.15)).mul(smoothstep(-0.12, 0.35, vSunMu)).add(coverDiffuse(vSunTransmittance, vSunMu));
    const lit = albedo.mul(direct.add(skyAmbient).add(U.nightBrightness));
    const surface = mix(albedo, lit, U.lightingEnabled);

    // Aerial perspective, then the fog (per pixel: a dense fog changes within a tile).
    const hazed = surface.mul(vTransmittance).add(overcast(vInscatter).mul(U.groundHaze));
    const color = mix(surface, hazed, U.atmosphereEnabled);
    return applyFog(color, cameraWorldMatrix.mul(vec4(positionView, 0)).xyz);
  })();

  const base = new MeshBasicNodeMaterial();
  base.name = 'GlobeTile';
  base.positionNode = positionNode;
  base.colorNode = colorNode;
  const clipped = new MeshBasicNodeMaterial();
  clipped.name = 'GlobeTileClipped';
  clipped.positionNode = positionNode;
  clipped.colorNode = colorNode;
  clipped.maskNode = regionMaskNode();
  shared = { base, clipped };
  return shared;
}

/**
 * Creates a tile material. Every tile material is a `NodeMaterialInstance`
 * of one shared node material: three builds the node graph and computes its
 * cache key once, instead of walking the (large, atmosphere-heavy) graph for
 * every new tile, which made zooming spike the frame time.
 */
export function createTileMaterial(texture: Texture = placeholder, level = 0, clipped = false): TileMaterial {
  const nodes = sharedNodes();
  const material = new NodeMaterialInstance(clipped ? nodes.clipped : nodes.base) as TileMaterial;
  material.imageryMap = texture;
  material.imageryTransform = new Vector4(0, 0, 1, 1);
  material.fadeMap = texture;
  material.fadeTransform = new Vector4(0, 0, 1, 1);
  material.fade = 1;
  material.overlayMap = EMPTY_OVERLAY;
  material.overlayTransform = new Vector4(0, 0, 1, 1);
  material.tileLevel = level;
  material.morph = 1;
  return material;
}

/**
 * A copy of a tile material on the plain or the clipped base (an instance cannot change its
 * node material). Shares the source's textures and transform vectors; dispose the source.
 */
export function retargetTileMaterial(source: TileMaterial, clipped: boolean): TileMaterial {
  const m = createTileMaterial(source.imageryMap, source.tileLevel, clipped);
  m.imageryTransform = source.imageryTransform;
  m.fadeMap = source.fadeMap;
  m.fadeTransform = source.fadeTransform;
  m.fade = source.fade;
  m.overlayMap = source.overlayMap;
  m.overlayTransform = source.overlayTransform;
  m.morph = source.morph;
  m.wireframe = source.wireframe;
  return m;
}

/**
 * Rebuilds every tile material after a pipeline-level change such as
 * `wireframe`. `needsUpdate` on an instance does nothing: instances share
 * the version of their node material.
 *
 * @advanced
 */
export function refreshTileMaterials(): void {
  if (!shared) return;
  shared.base.needsUpdate = true;
  shared.clipped.needsUpdate = true;
}
