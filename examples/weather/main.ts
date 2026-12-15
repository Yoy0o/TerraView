/**
 * 天气：一个天气状态（预设 + 逐项覆盖 + 过渡）统一驱动云、雾与能见度、阴天变暗、雨雪和风。
 *
 * 天气在子路径 `terra-viewer/weather` 里：`weatherKit(viewer).set({ preset: 'rain' }, { duration: 5 })`。
 * 不调用 `set` 时天气是关的（没有雾和雨雪，云由宿主自己管）。雾与能见度、阴天变暗是主入口的
 * `viewer.fog` / `viewer.skyCover`，天气包按天气状态替你设置；它们只影响画面，加载照常（能见度以外的
 * 瓦片会放宽精度）。
 */
import 'terra-viewer/style.css';
import { AWS_TERRARIUM, findImageryPreset, GeoViewer } from 'terra-viewer';
import { weatherKit, type ResolvedWeather, type WeatherOptions, type WeatherPreset } from 'terra-viewer/weather';
import sampleOffice from '../../docs/examples/sample-office.building.json';
import { setupExample } from '../shared/ui';

const ui = setupExample('weather');

const viewer = await GeoViewer.create({
  container: ui.container,
  imagery: findImageryPreset('esri-imagery')!.create(),
  terrain: AWS_TERRARIUM,
  // 示例建筑东南方的低空，朝西北看
  initialView: { longitude: 116.3995, latitude: 39.9968, height: 120, heading: 320, pitch: -12 },
});
ui.attach(viewer);

// 真实光照：阴天变暗、雨雪的亮度都跟着太阳和天空走（地图模式下也能用，颜色是固定的）
viewer.lighting = true;
viewer.date = new Date(Date.UTC(2026, 5, 15, 3)); // 北京时间 11:00
const building = viewer.indoor.add(sampleOffice);

// 每个 viewer 一个天气包，随 viewer 释放
const weather = weatherKit(viewer);
// 先给一个小雨：预设填满所有字段，后面的字段覆盖预设
weather.set({ preset: 'rain', precipitation: 0.4 });

// ---------------------------------------------------------------- 预设

const PRESETS: [WeatherPreset, string][] = [
  ['clear', '晴'],
  ['cloudy', '多云'],
  ['overcast', '阴'],
  ['rain', '雨'],
  ['storm', '暴雨'],
  ['snow', '雪'],
  ['fog', '雾'],
  ['haze', '霾'],
];

ui.section('天气预设（5 秒过渡）');
ui.buttons(PRESETS.map(([preset, label]) => [label, () => weather.set({ preset }, { duration: 5 })]));
ui.note('过渡中再切换，会从当前画面出发；风按速度矢量插值，转向时经过无风而不是绕一圈。');

// ---------------------------------------------------------------- 逐项调整

ui.section('逐项调整');
const apply = (options: WeatherOptions) => weather.set(options); // 不给 duration：立即生效
const toVisibility = (x: number) => (x >= 1 ? Infinity : 100 * Math.pow(500, x)); // 100 m … 50 km，最右无雾
const visibility = ui.slider('能见度', { min: 0, max: 1, step: 0.01, value: 0.4, format: (x) => (x >= 1 ? '无雾' : `${Math.round(toVisibility(x))} m`) }, (x) =>
  apply({ visibility: toVisibility(x) }),
);
const precipitation = ui.slider('降水强度', { min: 0, max: 1, step: 0.05, value: 0.4, format: (v) => v.toFixed(2) }, (v) => apply({ precipitation: v }));
const cover = ui.slider('云量', { min: 0, max: 1, step: 0.05, value: 0.88, format: (v) => v.toFixed(2) }, (v) => apply({ cloudCover: v }));
const wind = ui.slider('地面风', { min: 0, max: 20, step: 0.5, value: 5, format: (v) => `${v} m/s` }, (v) => apply({ wind: { speed: v } }));
const snow = ui.toggle('降雪', false, (on) => apply({ precipitationType: on ? 'snow' : 'rain' }));
ui.toggle('暂停雨雪', false, (on) => (weather.paused = on)); // 停住后画面可以静止下来做超采样

// 控件对齐到当前天气（切换预设后也一样）
function syncControls(w: ResolvedWeather): void {
  const set = (input: HTMLInputElement, value: number) => {
    input.value = String(value);
    input.dispatchEvent(new Event('input')); // 让数值显示跟上（会再 set 一次同样的值，无害）
  };
  set(visibility, Number.isFinite(w.visibility) ? Math.log(w.visibility / 100) / Math.log(500) : 1);
  set(precipitation, w.precipitation);
  set(cover, w.cloudCover);
  set(wind, w.wind.speed);
  snow.checked = w.precipitationType === 'snow';
}
syncControls(weather.get()!);
weather.events.on('change', ({ weather: w }) => syncControls(w));

// ---------------------------------------------------------------- 视角

ui.section('视角');
ui.buttons([
  ['楼前', () => void viewer.flyToEntity(building, { heading: 320, pitch: -12 })],
  ['进入一层（室内没有雨雪和雾）', () => void viewer.indoor.enter(viewer.indoor.getById('B-F1'))],
  ['回到室外', () => void viewer.indoor.enter(null)],
  ['云下 600 m', () => void viewer.flyTo({ longitude: 116.37, latitude: 39.97, height: 650, heading: 40, pitch: -8 })],
  ['太空（天气淡出）', () => void viewer.flyTo({ longitude: 112, latitude: 30, height: 1.6e7, heading: 0, pitch: -90 })],
]);
