/**
 * `terra-viewer/effects`: animated effects for dashboards and digital twins, as a subpath of the
 * package. Hosts that do not import it pay nothing; it uses the viewer only through the public
 * API of `terra-viewer` (kept external, so the page has one viewer and one three).
 *
 * ```ts
 * import { effectKit } from 'terra-viewer/effects';
 * const fx = effectKit(viewer);
 * fx.addScan({ type: 'radar', center: [116.39, 39.99], radius: 800 });
 * ```
 *
 * See docs/api.md §1.16 / §3.10 and the guide chapter "Animated effects" (docs/guide/animated-effects.md).
 */
export { effectKit, EffectKit } from './EffectKit';
export type { AnyEffectLayer } from './EffectKit';
export { EffectLayer } from './EffectLayer';
export type { EffectLayerEvents, EffectLayerKind, EffectLayerOptions } from './EffectLayer';
export { ScanLayer } from './Scans';
export type { ScanOptions } from './Scans';
export { WallLayer } from './Walls';
export type { WallOptions } from './Walls';
export { WALL_PATTERNS } from './flowMaterials';
export type { WallPattern } from './flowMaterials';
export { FlowLineLayer, FlyLineLayer } from './Lines';
export type { FlowLine, FlowLinesOptions, FlyLine, FlyLinesOptions } from './Lines';
export { ColorLut, SceneBloom } from './Looks';
export type { BloomSettings, LutSettings } from './Looks';
export { LUT_PRESETS, LUT_SIZE, SCAN_TYPES, lutPresetData } from './effectMath';
export type { GeoPoint, LutPreset, ScanType } from './effectMath';
