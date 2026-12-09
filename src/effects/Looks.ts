/**
 * Looks of the whole picture: global bloom (`EffectKit.bloom`) and color look-up tables
 * (`EffectKit.lut`). Both are post effects of the viewer's pipeline, inactive (free) until turned on.
 *
 * - Bloom is a linear-stage effect (order 90: after the scans, before the selective glow of
 *   marked objects): three's `BloomNode` on everything brighter than `threshold` (linear
 *   luminance before tone mapping), so bright scans, walls and lines, the sun's glint and lit
 *   windows get a halo. The selective glow of `viewer.effects` stays as it was.
 * - The LUT is a display-stage effect (order 10: after the color grading, before the outline):
 *   a 3D table applied to the tone-mapped (sRGB) picture, a preset (`LutPreset`) or a table of
 *   the host's (`Data3DTexture`, e.g. converted from a `.cube` file).
 */
import { ClampToEdgeWrapping, Data3DTexture, LinearFilter, RGBAFormat, UnsignedByteType } from 'three';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { lut3D } from 'three/addons/tsl/display/Lut3DNode.js';
import { clamp, texture3D, uniform, vec4 } from 'three/tsl';
import type { PostEffect, PostInputs } from 'terra-viewer';
import { LUT_PRESETS, LUT_SIZE, lutPresetData, type LutPreset } from './effectMath';
import { nonNegative, optionError } from './errors';
import type { TSLNode } from './tsl';

/** Settings of `EffectKit.bloom`. */
export interface BloomSettings {
  /** Default false. */
  enabled: boolean;
  /** Multiplier of the halo. Default 0.8. */
  strength: number;
  /** Spread of the halo, 0..1. Default 0.4. */
  radius: number;
  /** Linear luminance above which a pixel blooms (1 ≈ white after tone mapping). Default 1. */
  threshold: number;
  /** Luminance over which the bloom fades in above the threshold. Default 0.4. */
  smoothing: number;
}

const BLOOM_DEFAULTS: BloomSettings = { enabled: false, strength: 0.8, radius: 0.4, threshold: 1, smoothing: 0.4 };

/** Global bloom (`EffectKit.bloom`). */
export class SceneBloom implements PostEffect {
  readonly name = 'tv-effects-bloom';
  readonly stage = 'linear' as const;
  readonly order = 90;
  readonly graphVersion = 0;
  private settings: BloomSettings = { ...BLOOM_DEFAULTS };
  private readonly strength = uniform(BLOOM_DEFAULTS.strength);
  private readonly radius = uniform(BLOOM_DEFAULTS.radius);
  private readonly threshold = uniform(BLOOM_DEFAULTS.threshold);
  private node: TSLNode = null;
  private size = 0;

  /** Created by the kit. */
  constructor(private readonly changed: () => void) {}

  /** Current settings. */
  get(): Readonly<BloomSettings> {
    return { ...this.settings };
  }

  /** Changes some settings (the others keep their values). */
  set(settings: Partial<BloomSettings>): void {
    const s = { ...this.settings, ...settings };
    s.enabled = s.enabled === true;
    nonNegative(s.strength, 'BloomSettings.strength');
    nonNegative(s.threshold, 'BloomSettings.threshold');
    nonNegative(s.smoothing, 'BloomSettings.smoothing');
    if (!Number.isFinite(s.radius)) throw optionError('BloomSettings.radius', 'a number 0..1');
    s.radius = Math.min(1, Math.max(0, s.radius));
    this.settings = s;
    this.strength.value = s.strength;
    this.radius.value = s.radius;
    this.threshold.value = s.threshold;
    if (this.node) this.node.smoothWidth.value = Math.max(1e-3, s.smoothing);
    this.changed();
  }

  /** Shorthand for `set({ enabled })`. */
  get enabled(): boolean {
    return this.settings.enabled;
  }

  set enabled(value: boolean) {
    this.set({ enabled: value });
  }

  get active(): boolean {
    return this.settings.enabled && this.settings.strength > 0;
  }

  /** Bright target and 5 blurred mips (×2) at half resolution and below, RGBA16F. */
  get gpuBytes(): number {
    return this.node ? this.size * 0.25 * 8 * 2.7 : 0;
  }

  prepare(frame: { width: number; height: number }): void {
    this.size = frame.width * frame.height;
  }

  build(input: TSLNode, _inputs: PostInputs): TSLNode {
    // The input chain differs with every graph: a new node (its targets are allocated on first use).
    this.node?.dispose();
    this.node = bloom(input, this.strength, this.radius, this.threshold);
    this.node.smoothWidth.value = Math.max(1e-3, this.settings.smoothing);
    return vec4(input.rgb.add(this.node.rgb), input.a);
  }

  dispose(): void {
    this.node?.dispose();
    this.node = null;
  }
}

/** Settings of `EffectKit.lut`. */
export interface LutSettings {
  /** A built-in look, a table of the host's, or null (off). Default null. */
  table: LutPreset | Data3DTexture | null;
  /** 0..1: how much of the table's color replaces the picture's. Default 1. */
  intensity: number;
}

/** A table texture (RGBA8, `size`³). */
function lutTexture(data: Uint8Array, size: number, name: string): Data3DTexture {
  const t = new Data3DTexture(data, size, size, size);
  t.format = RGBAFormat;
  t.type = UnsignedByteType;
  // Linear filtering: interpolates the table, and WebGPU gives nearest-filtered textures no sampler (AGENTS.md §7).
  t.minFilter = LinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.unpackAlignment = 1;
  t.name = name;
  t.needsUpdate = true;
  return t;
}

function presetTexture(preset: LutPreset): Data3DTexture {
  return lutTexture(lutPresetData(preset, LUT_SIZE), LUT_SIZE, `tv-effects-lut-${preset}`);
}

/** The identity table at 2³ (holds the slot until a table is set). */
function identityTexture(): Data3DTexture {
  const data = new Uint8Array(8 * 4);
  for (let i = 0; i < 8; i++) data.set([(i & 1) * 255, ((i >> 1) & 1) * 255, ((i >> 2) & 1) * 255, 255], i * 4);
  return lutTexture(data, 2, 'tv-effects-lut-identity');
}

/** Color look-up table (`EffectKit.lut`). */
export class ColorLut implements PostEffect {
  readonly name = 'tv-effects-lut';
  readonly stage = 'display' as const;
  readonly order = 10;
  readonly graphVersion = 0;
  private settings: LutSettings = { table: null, intensity: 1 };
  private readonly presets = new Map<LutPreset, Data3DTexture>();
  private readonly intensity = uniform(1);
  private readonly placeholder = identityTexture();
  private readonly lutTexture = texture3D(this.placeholder);
  private readonly size = uniform(2);
  private node: TSLNode = null;

  /** Created by the kit. */
  constructor(private readonly changed: () => void) {}

  /** Current settings. */
  get(): Readonly<LutSettings> {
    return { ...this.settings };
  }

  /**
   * Changes some settings. A host table is a `Data3DTexture` (cube, red fastest, display-space
   * values; use linear filtering); the kit does not dispose it.
   */
  set(settings: Partial<LutSettings>): void {
    const s = { ...this.settings, ...settings };
    const table = s.table;
    let tex: Data3DTexture | null = null;
    if (typeof table === 'string') {
      if (!LUT_PRESETS.includes(table)) throw optionError('LutSettings.table', `one of ${LUT_PRESETS.join(', ')}, a Data3DTexture or null`);
      tex = this.presets.get(table) ?? presetTexture(table);
      this.presets.set(table, tex);
    } else if (table !== null) {
      if (!(table instanceof Data3DTexture)) throw optionError('LutSettings.table', `one of ${LUT_PRESETS.join(', ')}, a Data3DTexture or null`);
      tex = table;
    }
    s.intensity = Math.min(1, Math.max(0, nonNegative(s.intensity, 'LutSettings.intensity')));
    this.settings = s;
    this.intensity.value = s.intensity;
    if (tex) {
      this.lutTexture.value = tex;
      this.size.value = tex.image.width;
      if (this.node) this.node.size.value = tex.image.width;
    }
    this.changed();
  }

  get active(): boolean {
    return this.settings.table !== null && this.settings.intensity > 0;
  }

  /** Bytes of the preset tables made so far (RGBA8). */
  get gpuBytes(): number {
    return this.presets.size * LUT_SIZE ** 3 * 4;
  }

  build(input: TSLNode, _inputs: PostInputs): TSLNode {
    this.node = lut3D(vec4(clamp(input.rgb, 0, 1), input.a), this.lutTexture, this.size.value, this.intensity);
    this.node.size.value = this.size.value;
    return this.node;
  }

  dispose(): void {
    for (const t of this.presets.values()) t.dispose();
    this.presets.clear();
    this.placeholder.dispose();
    this.node = null;
  }
}
