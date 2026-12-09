/**
 * 动态特效（子路径 `terra-viewer/effects`）：扩散 / 雷达 / 扫描线 / 高度扫描画在地面和建筑上，
 * 电子围栏、OD 飞线、道路流光，全局泛光与风格滤镜（LUT）。
 *
 * 特效包是单独的入口：不 import 它的宿主不增加体积；它只用 `terra-viewer` 的公共 API，
 * 页面上仍然只有一份 viewer 和 three。动画按 `fx.frameRate`（默认 30 帧/秒）刷新，
 * 暂停后画面可以静止并做静止超采样。
 */
import 'terra-viewer/style.css';
import { AWS_TERRARIUM, findImageryPreset, GeoViewer } from 'terra-viewer';
import { effectKit, LUT_PRESETS, type LutPreset, type ScanLayer, type ScanType, type WallPattern } from 'terra-viewer/effects';
import { setupExample } from '../shared/ui';

const ui = setupExample('animated-effects');

const viewer = await GeoViewer.create({
  container: ui.container,
  imagery: findImageryPreset('esri-imagery')!.create(),
  terrain: AWS_TERRARIUM,
  initialView: { longitude: 116.3905, latitude: 39.972, height: 2600, heading: 0, pitch: -38 },
});
ui.attach(viewer);

// 每个 viewer 一个特效包（重复调用返回同一个），viewer 销毁时一起释放
const fx = effectKit(viewer);

// ---------------------------------------------------------------- 扫描（画在像素所在的表面上：地形、3D Tiles、建筑）

const NEST: [number, number] = [116.3915, 39.9925]; // 国家体育场（鸟巢），度
const CUBE: [number, number] = [116.3863, 39.9927]; // 国家游泳中心（水立方）

const ripple = fx.addScan({ type: 'circle', center: NEST, radius: 700, rings: 2, color: '#38d6ff', period: 3 });
const radar = fx.addScan({ type: 'radar', center: CUBE, radius: 450, color: '#4ade80', period: 4, rings: 4 });

// ---------------------------------------------------------------- 围墙（电子围栏）

const PARK: [number, number][] = [
  [116.3835, 39.9862],
  [116.3985, 39.9862],
  [116.3985, 40.0005],
  [116.3835, 40.0005],
];
const fence = fx.addWall({ positions: PARK, closed: true, height: 45, color: '#22d3ee', pattern: 'rise', period: 2 });

// ---------------------------------------------------------------- 飞线（OD 弧线，彗星沿线跑）

const DESTINATIONS: [number, number][] = [
  [116.3972, 39.9163], // 故宫
  [116.4074, 39.9042], // 王府井
  [116.3266, 39.9991], // 清华
  [116.4551, 39.9219], // 国贸
  [116.2753, 39.9997], // 颐和园
];
const fly = fx.addFlyLines({
  lines: DESTINATIONS.map((to, i) => ({ from: NEST, to, color: i % 2 ? '#f59e0b' : '#38d6ff' })),
  width: 2.5,
  period: 2.5,
});

// ---------------------------------------------------------------- 流光（沿道路，速度按米/秒）

const flow = fx.addFlowLines({
  lines: [
    // 北四环（近似）
    { positions: [[116.355, 39.9832], [116.375, 39.9836], [116.3945, 39.9838], [116.418, 39.9842]] },
    // 北辰西路 / 北辰东路（近似）
    { positions: [[116.3858, 39.9845], [116.3858, 40.0045]], color: '#a78bfa' },
    { positions: [[116.3995, 39.9845], [116.3995, 40.0045]], color: '#a78bfa' },
  ],
  speed: 120,
  spacing: 400,
  trail: 160,
  width: 3,
});

// ---------------------------------------------------------------- 面板

ui.section('扫描');
const scanTypes: Array<[ScanType, string]> = [
  ['circle', '扩散圈'],
  ['radar', '雷达'],
  ['line', '扫描线'],
  ['height', '高度扫描（看建筑或 3D Tiles）'],
];
ui.select('鸟巢处的扫描', scanTypes, 'circle', (type) => ripple.set({ type }));
ui.toggle('水立方雷达', true, (on) => (radar.visible = on));
ui.slider('扫描周期', { min: 0, max: 8, step: 0.5, value: 3, format: (v) => (v === 0 ? '静止' : `${v} s`) }, (v) => {
  for (const s of fx.layers.filter((l): l is ScanLayer => l.kind === 'scan')) s.set({ period: v });
});

ui.section('围墙、飞线、流光');
const patterns: Array<[WallPattern, string]> = [
  ['rise', '上升条纹'],
  ['flow', '沿墙流动'],
  ['glow', '静态渐变'],
];
ui.select('围墙样式', patterns, 'rise', (pattern) => fence.set({ pattern }));
ui.slider('围墙高度', { min: 10, max: 150, step: 5, value: 45, format: (v) => `${v} m` }, (v) => fence.set({ height: v }));
ui.toggle('飞线', true, (on) => (fly.visible = on));
ui.slider('飞线弧高', { min: 0, max: 0.5, step: 0.05, value: 0.2, format: (v) => `${Math.round(v * 100)}% 长度` }, (v) => fly.set({ arc: v }));
ui.toggle('流光', true, (on) => (flow.visible = on));
ui.slider('流光速度', { min: 0, max: 400, step: 20, value: 120, format: (v) => `${v} m/s` }, (v) => flow.set({ speed: v }));

ui.section('画面');
ui.toggle('全局泛光', true, (on) => fx.bloom.set({ enabled: on }));
fx.bloom.set({ enabled: true, strength: 0.8, threshold: 1 });
ui.slider('泛光阈值', { min: 0.2, max: 3, step: 0.1, value: 1, format: (v) => v.toFixed(1) }, (v) => fx.bloom.set({ threshold: v }));
const LUT_NAMES: Record<LutPreset, string> = { tech: '科技蓝', night: '夜视', mono: '黑白' };
ui.select<LutPreset | 'none'>('风格滤镜', [['none', '无'], ...LUT_PRESETS.map((p): [LutPreset, string] => [p, LUT_NAMES[p]])], 'none', (v) =>
  fx.lut.set({ table: v === 'none' ? null : v }),
);
ui.slider('滤镜强度', { min: 0, max: 1, step: 0.05, value: 1, format: (v) => `${Math.round(v * 100)}%` }, (v) => fx.lut.set({ intensity: v }));

ui.section('动画');
ui.toggle('暂停（画面可以静止并超采样）', false, (on) => (fx.paused = on));
ui.slider('动画帧率', { min: 10, max: 60, step: 5, value: fx.frameRate, format: (v) => `${v} 帧/秒` }, (v) => (fx.frameRate = v));
const rate = ui.output('当前帧率');
setInterval(() => rate.set(`${viewer.stats.fps.toFixed(0)} 帧/秒${viewer.stats.still ? '（静止）' : ''}`), 500);

Object.assign(window, { viewer, fx });
