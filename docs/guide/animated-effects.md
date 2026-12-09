# 动态特效：扫描、围墙、飞线、流光

大屏、园区和城市孪生里常见的动态效果放在单独的子路径 `terra-viewer/effects` 里：

| 效果 | 方法 | 用途 |
| --- | --- | --- |
| 扫描 | `fx.addScan` | 扩散圈（预警范围、信号覆盖）、雷达扫描、扫描线、高度扫描（自下而上扫过建筑），画在像素所在的表面上：地形、3D Tiles、建筑、设备 |
| 围墙 | `fx.addWall` | 电子围栏、园区边界：沿路径的一圈发光墙，条纹上升或沿墙流动 |
| 飞线 | `fx.addFlyLines` | OD 连线、迁徙、航线：起点到终点的弧线，彗星沿线跑 |
| 流光 | `fx.addFlowLines` | 道路车流、管线、河流：贴地的线，光段按米/秒向前流动 |
| 全局泛光 | `fx.bloom` | 超过亮度阈值的部分都带光晕：扫描、围墙、飞线、灯光 |
| 风格滤镜 | `fx.lut` | 3D 查找表：科技蓝、夜视、黑白三种预设，或自己的 `.cube` 表 |

子路径是单独的入口：不 import 它的应用不增加体积（它约 60 KB，gzip 18 KB）。它只用 `terra-viewer` 的公共 API，打包后 `terra-viewer` 和 three 都只有一份。

```ts
import { effectKit } from 'terra-viewer/effects';

const fx = effectKit(viewer); // 每个 viewer 一个，重复调用返回同一个；viewer 销毁时一起释放

fx.addScan({ type: 'circle', center: [116.3915, 39.9925], radius: 700 });
fx.addWall({ positions: [[116.3835, 39.9862], [116.3985, 39.9862], [116.3985, 40.0005], [116.3835, 40.0005]], closed: true, height: 45 });
fx.addFlyLines({ lines: [{ from: [116.3915, 39.9925], to: [116.3972, 39.9163] }] });
fx.bloom.set({ enabled: true });
```

位置一律写成 `[经度, 纬度]`（度，贴地）或 `[经度, 纬度, 高度]`（米，WGS84 椭球高）。贴地的位置用 `viewer.surfaceHeight` 取地面高度：地球显示时是地形，隐藏时是可见 3D Tiles 的表面；地形加载得更精细时会重新取，图形跟着地面走。

## 扫描

```ts
const ripple = fx.addScan({
  type: 'circle',            // circle | radar | line | height
  center: [116.3915, 39.9925],
  radius: 700,               // 米
  color: '#38d6ff',
  intensity: 2,              // 亮度倍数，超过 1 左右会带泛光（开了 fx.bloom 时）
  period: 3,                 // 一个周期的秒数，0 表示静止
  rings: 2,                  // circle：同时几圈；radar：几道距离环
});
ripple.set({ type: 'radar', period: 4 }); // 之后可以改任何选项，类型也能换；没给过的选项取新类型的默认值
```

| 类型 | 画面 | 专有选项 |
| --- | --- | --- |
| `circle` | 从中心向外扩散的圆环 | `rings`（1–4，默认 1），`width`（环的宽度，默认半径的 12%） |
| `radar` | 绕中心转动的扇形光束和距离环 | `sweep`（光束拖尾的角度，默认 70°），`rings`（0–8，默认 4） |
| `line` | 一条光带横扫过圆盘 | `heading`（前进方向，自北顺时针，度，默认 90 即向东），`width` |
| `height` | 一层水平光带自下而上扫过 | `range`（`[下, 上]`，米，相对中心高度，默认 `[0, 120]`），`width` |

扫描是一个后期效果：每个像素按场景深度还原出它在扫描中心东北天坐标系里的位置，再按类型计算亮度，加到画面上。所以它落在像素所在的任何表面上，不需要知道下面是什么，也不改任何材质；建筑、3D Tiles 会被"扫过"。同时最多画 16 个扫描（超出的不画）。两个限制：高斯泼溅不写深度，扫描会画在它背后的表面上；玻璃这类透明表面上看到的是它背后那个表面的扫描。

`height` 要有立体的东西才看得出效果：3D Tiles 的城市模型、建筑或自己的模型。在平地上它只是一条亮线经过。

## 围墙

```ts
const fence = fx.addWall({
  positions: park,           // 路径，至少 2 个点
  closed: true,              // 首尾相连
  height: 45,                // 米
  pattern: 'rise',           // rise：条纹上升；flow：亮段沿墙流动；glow：静态渐变
  period: 2,
  bands: 3,                  // rise：同时几道条纹
  spacing: 200,              // flow：两个亮段相隔多少米
});
```

墙脚每 15 米取一次地面高度，墙随地形起伏；路径上给了高度的点按给定的高度连接。墙底最亮、向上渐隐，顶边有一条细亮线。

## 飞线

```ts
fx.addFlyLines({
  lines: destinations.map((to) => ({ from: origin, to, color: '#f59e0b' })),
  arc: 0.2,                  // 弧顶高出两端连线的高度，占长度的比例
  maxArc: 600_000,           // 弧顶最高多少米（洲际连线不至于飞出大气层）
  period: 2.5,               // 彗星从起点跑到终点的秒数
  trail: 0.3,                // 拖尾占整条线的比例
  width: 2,                  // CSS 像素
  base: 0.15,                // 整条线的底色亮度
});
```

弧线沿大圆走，长距离的线也跟着地球的曲率。各条线的彗星错开出发，不会整齐划一。线宽按屏幕像素算，远近一样粗。

## 流光

```ts
fx.addFlowLines({
  lines: [{ positions: road }, { positions: pipe, color: '#a78bfa' }],
  speed: 120,                // 米/秒
  spacing: 400,              // 两个光段相隔多少米
  trail: 160,                // 每个光段（渐隐的尾巴）多长，米
  lift: 2,                   // 贴地的线抬高多少米，避免在两个采样点之间钻进地面
});
```

线每 20 米取一次地面高度。光段的位置在 CPU 上按 `speed × 时间` 取模算好再交给着色器，运行多久都不会因为浮点精度而抖动。

## 隐藏、移除、绑定到层级

每个图层都有 `visible`、`set(options)`、`options`、`dispose()`，`change` 事件（`layer.events.on('change', …)`），以及 `level`：

```ts
fence.visible = false;
fly.dispose();             // 或 fx.remove(fly)；fx.clear() 移除全部
fx.layers;                 // 当前的图层

// 只在三楼显示的围栏（和高斯泼溅、3D Tiles 的 level 选项一样，见“建筑、层级与实体”）
fx.addWall({ positions: zone, closed: true, height: 3, level: { entity: 'floor-3' } });
```

围墙和线条在 `fx.root`（`viewer.scene` 里的一个组）下面，**不参与拾取**：点击会穿过它们落到后面的地面或建筑上。开了局部场景（沙盘）时，区域外的部分被裁掉。

## 泛光与风格滤镜

```ts
fx.bloom.set({ enabled: true, strength: 0.8, radius: 0.4, threshold: 1 });
fx.lut.set({ table: 'tech' });           // tech（科技蓝）| night（夜视）| mono（黑白）| null（关闭）
fx.lut.set({ intensity: 0.6 });          // 与原画面混合
```

- **泛光**在色调映射之前，对线性亮度超过 `threshold` 的部分做光晕（`threshold: 1` 大约是色调映射后接近白色的亮度）。扫描、围墙、飞线默认的亮度都超过 1，打开泛光就会发光；太阳的反光、亮着的窗也会。它和 `viewer.effects` 的选择性发光是两回事，可以同时用。
- **风格滤镜**在色调映射之后、描边之前，作用于整个画面（顶牌是 HTML，不受影响）。自己的查找表用 `Data3DTexture`（立方体，红色变化最快，显示空间的值，线性过滤）传给 `table`；`.cube` 文件可以用 three.js 的 `LUTCubeLoader` 读出 `texture3D`。特效包不会释放宿主传入的表。
- 两者关闭时不占任何开销。

## 帧率与静止

有在动的图层时，特效包按 `fx.frameRate`（默认 30 帧/秒，10–60）要求 viewer 刷新：画面安静下来也保持这个帧率，不会到 60 帧，但也不会静止。慢节奏的大屏可以设低一点省电：

```ts
fx.frameRate = 20;
fx.paused = true;   // 所有动画停在当前位置：画面可以静止、做静止超采样、停止重画
fx.time = 0;        // 特效包的时钟（秒），所有动画的相位都由它算出
```

`period: 0`、`speed: 0` 的图层不算在动。图层全部隐藏、全部移除，或者暂停，帧率要求就撤销了。规则和 viewer 的静止判定一致，见 [加载、错误与性能](./performance.md)。

## 自己写扩展

特效包用到的接口都是公共的（高级）：`viewer.addExtension({ update(dt), frameRate, dispose })` 在每次帧更新时调用、声明自己需要的帧率、在 viewer 销毁时释放；`viewer.postProcessing.add(effect)` 加后期效果，`PostEffect.frameRate` 声明效果自己在动时需要的帧率；`regionMaskNode()` 作为材质的 `maskNode` 让自己的材质也按局部场景的区域裁剪。见 [API 参考](../api.md) §1.16。

## 示例

<ExampleFrame id="animated-effects" />

示例源码：[examples/animated-effects/main.ts](../../examples/animated-effects/main.ts)。鸟巢一带：扩散圈、水立方的雷达、奥林匹克公园的电子围栏、到市内几处的飞线、周边道路的流光；面板可以切换扫描类型、围墙样式、泛光、风格滤镜，暂停动画后画面会静止下来。示例里的底图是卫星影像，在暗色底图上效果更明显。
