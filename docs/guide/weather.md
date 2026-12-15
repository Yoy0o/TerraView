# 天气：雾、阴天、雨雪

天气放在子路径 `terra-viewer/weather` 里，和[云](./environment.md#云层与体积云)是同一个包。一个**天气状态**统一驱动下面这些，切换时平滑过渡：

| 项 | 画面上 |
| --- | --- |
| 云量、云底、厚度 | 云壳与近地的体积云（同一个包里的 `clouds`） |
| 能见度、雾高 | 雾：建筑、地形、3D Tiles、天空、云、高斯泼溅都被它衰减并蒙上雾色，近浓远淡，贴地的雾在山谷里更浓 |
| 阴天 | 云量超过一半起，直射阳光让位于漫射光，天空和远处变灰，太阳隐去 |
| 降水 | 雨线或雪花，从镜头前一直到几十米外，再远是雨幕 |
| 风 | 体积云和雨雪共用：雨线随风倾斜，云随风移动 |

不 import 天气包的应用不增加体积（约 108 KB，gzip 33 KB，与云共用）。它只用 `terra-viewer` 的公共 API，打包后 `terra-viewer` 和 three 都只有一份。

```ts
import { weatherKit } from 'terra-viewer/weather';

const weather = weatherKit(viewer); // 每个 viewer 一个，重复调用返回同一个；viewer 销毁时一起释放

weather.set({ preset: 'rain' }, { duration: 5 }); // 5 秒内变成雨天
weather.set({ visibility: 800 });                 // 在当前天气上只改能见度，立即生效
weather.get();                                    // 当前天气的所有字段（副本）
```

不调用 `set` 时天气是关的：没有雾和雨雪，云完全由你经 `weather.clouds` 管理。只用云的应用照旧，不受影响。

## 预设

| 预设 | 云量 | 降水 | 能见度 | 风 | 适合 |
| --- | --- | --- | --- | --- | --- |
| `clear` 晴 | 0.15 | — | 无雾 | 4 m/s | 默认画面加少量云 |
| `cloudy` 多云 | 0.55 | — | 无雾 | 6 m/s | 有体积感的积云 |
| `overcast` 阴 | 0.95 | — | 20 km | 7 m/s | 全阴、没有影子 |
| `rain` 雨 | 0.88 | 雨 0.6 | 6 km | 5 m/s | 中雨 |
| `storm` 暴雨 | 1 | 雨 1 | 2 km | 12 m/s | 大雨、低云、强风 |
| `snow` 雪 | 0.9 | 雪 0.6 | 2.5 km | 3 m/s | 中雪 |
| `fog` 雾 | 0.7 | — | 400 m | 1.5 m/s | 贴地的浓雾（雾高 150 m） |
| `haze` 霾 | 0.3 | — | 4 km | 1 m/s | 发黄的灰霾（散射比例低、偏暖） |

预设填满所有字段；同时给的字段覆盖预设，例如小雨：`weather.set({ preset: 'rain', precipitation: 0.3 })`。各预设的完整取值用 `weatherPreset('rain')` 读。

## 字段

省略的字段保持原值；不合法的值被丢弃或夹紧。

| 字段 | 说明 |
| --- | --- |
| `cloudCover` | 云量 0–1。也决定阴天的程度：0.5 以下不变暗，0.95 以上全阴 |
| `precipitation` | 降水强度 0–1，0 为不下 |
| `precipitationType` | `'rain'` 或 `'snow'`；切换时两种粒子交叉淡化 |
| `visibility` | 近地面的能见度，米（远处黑色物体的对比度降到 2 % 的距离）；`Infinity` 为无雾 |
| `fogHeight` | 雾的密度每升高多少米降到约三分之一：150 m 是贴地的浓雾，1500 m 是一层厚霾；`Infinity` 为不分高低的均匀雾 |
| `fogVisualScale` | 只改画面上的雾浓度（0–4），加载仍按 `visibility` 放宽（见下文） |
| `fogAlbedo` | 雾散射光的比例 0–1：0.9 是白雾，0.6 左右是灰霾 |
| `fogTint` | 雾散射光的颜色，线性 RGB 0–1，霾、沙尘可以偏黄 |
| `wind` | `{ speed, heading }`：近地风速（米/秒，0–60）和风吹去的方向（度，自北顺时针） |
| `cloudBase` / `cloudThickness` / `cloudDensity` | 体积云的云底（椭球高，米）、厚度（米）、密度倍数 |

## 过渡与事件

`set` 的第二个参数 `{ duration }`（秒）让所有字段一起平滑过渡：能见度按"雾的浓度"变化（从无雾到 400 m 是均匀变浓，而不是先在几十公里处停很久），风按速度矢量插值（东风转西风会先减弱再增强，不会绕一圈），雨换成雪时两种粒子交叉淡化。过渡中再 `set` 从当前画面出发。

```ts
weather.events.on('change', ({ weather, duration }) => console.log('天气改为', weather.preset, duration));
weather.events.on('settled', () => console.log('过渡结束'));
weather.transitioning; // 是否在过渡中
```

一个模拟天气变化的例子：先晴，十秒后转阴，再转雨。

```ts
weather.set({ preset: 'clear' });
setTimeout(() => weather.set({ preset: 'overcast' }, { duration: 8 }), 10_000);
weather.events.on('settled', ({ weather: w }) => {
  if (w.preset === 'overcast') weather.set({ preset: 'rain' }, { duration: 6 });
});
```

## 雨雪

雨雪是相机周围的粒子，**固定在世界里**：走过雨里会穿过雨滴，而不是带着雨走；开车冒雨前进时雨线变长、斜向镜头。粒子会被建筑和地形挡住，近处浓、远处淡，并加上雾。几十米以外是环绕相机的雨幕。

- **在哪里显示**：相机在云底以下时完整显示，升到两倍云底高度时淡出，高空看不到；进入建筑的楼层、房间时在 0.4 秒内淡出，回到室外淡入；建筑在展台背景上时不显示。
- **粒子数**：按显存档位（`viewer.gpu.weather.particles`：low 4,000、medium 16,000、high 32,000、ultra 64,000），乘以强度的平方根。
- **帧率**：下雨下雪时 viewer 按 `weather.frameRate`（默认 30，10–60）刷新，画面不静止、不做超采样。`weather.paused = true` 让雨雪停在原处，画面可以静止下来（云按自己的风继续动，要完全静止再把风设为 0）。
- **代价**：一次实例化绘制，外加一张画布大小的缓冲（1080p 约 16 MB，下雨时才分配）。拾取、阴影、透明排序都不受影响：点击会穿过雨落到后面的物体上。

## 雾、能见度与加载

雾随高度指数变稀，参考高度跟着相机下方的地面走（越过悬崖时有 1.5 秒的缓动，不跳变）。相机离地 20 km 起雾逐渐淡出，60 km 以上看不到雾：天气是近地的，从太空看地球仍是晴的。

**看不见的东西不加载那么细**：雾里的地球瓦片按看清的程度放宽精度（最多 6 倍），3D Tiles 的远处也一样放宽。能见度 1 km 时地球瓦片数约降到三分之一，省流量也省显存。只想让画面雾一些、又不想影响加载，用 `fogVisualScale` 调浓度，不改 `visibility`。

## 不用天气包，直接用雾和阴天

雾和阴天其实是主入口的两个钩子，天气包每帧按天气状态设置它们。不需要雨雪和云、只要一层雾时，可以直接用（高级 API）：

```ts
viewer.fog.set({ visibility: 1500, height: 50, scaleHeight: 300 }); // 能见度 1.5 km，海拔 50 m 起越高越稀
viewer.fog.set({ undulation: 80, undulationScale: 3000 });           // 雾层高低起伏，山谷里更浓
viewer.skyCover = 0.7;                                                // 阴天七成
viewer.fog.set({ visibility: Infinity });                             // 关掉雾
```

`viewer.fog` 的完整选项见 [API 参考](../api.md) §1.13。用了天气包之后不要再自己写这两个钩子，天气每帧会把它们改回去。

## 示例

<ExampleFrame id="weather" />

示例源码：[examples/weather/main.ts](../../examples/weather/main.ts)。点预设看 5 秒过渡；"进入一层"看雨和雾在室内淡出；"太空"看天气随高度淡出。演示应用里可以用 URL 参数 `?weather=rain`（以及 `?visibility=800`、`?precipitation=0.3`、`?weatherFade=5`）直接带着天气打开。
