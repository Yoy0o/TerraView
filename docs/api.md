# TerraView 公共 API

面向在应用里嵌入 TerraView 的开发者。这里列的是从包入口 `terra-viewer`（`src/index.ts`）导出的内容；没有导出的模块是内部实现，随时可能变。各子系统的细节在 [docs/agents/](agents/)。

> 状态：0.2.0（首个对外版本，发布说明见 [releases/v0.2.0.md](releases/v0.2.0.md)），npm 包名 `terra-viewer`。0.x 阶段次版本号可以有破坏性变更，变更记入 [CHANGELOG](../CHANGELOG.md)。

## 1. 接入

```ts
import 'terra-viewer/style.css';
import { GeoViewer, IMAGERY_PRESETS } from 'terra-viewer';

const viewer = await GeoViewer.create({
  container: document.getElementById('map')!,
  imagery: IMAGERY_PRESETS[0].create(), // 底图影像源，必填
});
```

| 事项 | 说明 |
| --- | --- |
| 包入口 | `terra-viewer`（ES 模块，`dist/terraview.js`，类型在 `dist/types/`）；`terra-viewer/style.css`；子路径 `terra-viewer/effects`（动态特效，§1.16）、`terra-viewer/weather`（天气：云，§1.13），不用不占体积 |
| peer 依赖 | `three` 0.187.x、`3d-tiles-renderer` 0.5.x，由宿主安装，不打进包。TypeScript 宿主另装 `@types/three@0.187.0` |
| TypeScript 解析 | 宿主的 `moduleResolution` 用 `bundler`（Vite、webpack 等打包工具的工程）或 `node16` / `nodenext`，两个入口和 three 的类型都完整。`node10`（旧的 `node`）不读 `exports`：子路径 `terra-viewer/effects`、`terra-viewer/weather` 的类型经 `package.json` 的 `typesVersions` 也能找到，但 `three/webgpu` 等 three 自己的子路径在这种解析下找不到类型（three 的类型包只经 `exports` 提供），不推荐 |
| 浏览器 | WebGPU（Chrome / Edge 113+），没有时自动回退 WebGL 2；`forceWebGL: true` 强制 WebGL 2 |
| 打包工具 | Worker 是 `dist/assets/*.worker-*.js`，用 `new URL(..., import.meta.url)` 引用。Vite 8（开发与构建）已实测；webpack 5（style-loader / css-loader）已实测：构建、运行，以及 Draco、KTX2、meshopt 模型的实际解码（不用设解码器路径） |
| 释放 | `viewer.dispose()`：停止渲染循环，释放 GPU 资源、Worker、监听，移除 canvas，恢复容器 |

### 1.1 容器

`container` 可以是任意有尺寸的元素，不必铺满窗口；尺寸变化由内部的 `ResizeObserver` 跟随。`GeoViewer` 对容器做三件事，`dispose()` 时恢复：

- 加 `tv-viewer` 类（样式作用域，并让顶牌的 `z-index` 留在 viewer 内部）。
- `position` 是 `static` 时改成 `relative`（顶牌层相对容器定位）。
- 没有 `tabindex` 时设为 `-1`，用来接收键盘。

### 1.2 样式与主题

`terra-viewer/style.css` 只管 SDK 创建的元素，类名都以 `tv-` 开头：

| 类 | 元素 |
| --- | --- |
| `.tv-viewer` | 容器 |
| `.tv-canvas` | 渲染用的 canvas |
| `.tv-marker-layer`（密集时加 `.tv-dense`） | 顶牌层 |
| `.tv-marker`（`.tv-interactive`、`.tv-occluded`） | 单个顶牌的定位外壳 |
| `.tv-card` + `.tv-<样式名>`（`.tv-selected`） | 顶牌内容，样式名见 [markers.md](agents/markers.md) §2 |

主题变量设在容器或任意祖先上：`--tv-font`、`--tv-text`、`--tv-muted`、`--tv-card-bg`；单个顶牌的强调色是 `--tv-accent`（由 `color` 选项设置）。自定义顶牌可以直接给 `viewer.markers.add({ element })` 传自己的元素，不必用内置样式。

### 1.3 键盘与焦点

相机快捷键（W A S D / 方向键平移，Q E 转向，R F 俯仰）只在焦点位于 viewer 内时生效，不监听 `window`：同页多个 viewer 互不影响，宿主的输入框和快捷键不受干扰。点击 canvas 或顶牌会让 viewer 获得焦点；要一打开就能用键盘，调用 `viewer.canvas.focus()`。带 Ctrl / Meta / Alt 的组合键不处理。`viewer.controller.enableKeyboard = false` 关闭。

Esc 返回上一级之类的全局快捷键属于应用，SDK 不注册，写法见 `demo/main.ts`。

### 1.4 解码器

glTF 的 Draco、KTX2（Basis）解码器默认用宿主安装的 three.js 自带的文件，由宿主的打包工具处理。要自己托管时：

```ts
GeoViewer.create({ container, imagery, decoderPath: '/libs/draco/gltf/', transcoderPath: '/libs/basis/' });
```

### 1.5 凭证

天地图、Cesium ion、Google、Mapbox、MapTiler 的密钥由宿主作为参数传入（`IMAGERY_PRESETS[i].create(key)`、`cesiumIonTerrain(token)`、`addTileset({ source: { type: 'google', apiKey } })` 等）。SDK 不保存、不内置任何凭证。

### 1.6 语言与错误

SDK 自己生成、会给最终用户看的文字只有几类，默认中文（`zh-CN`），可以切换成英文或逐项改写：

```ts
GeoViewer.create({ container, imagery, locale: 'en' });
GeoViewer.create({ container, imagery, messages: { entityProperties: { area: '建筑面积' }, pointLayerName: '站点' } });
```

| 文字 | 来源 | zh-CN / en |
| --- | --- | --- |
| BIM 实体的自动属性名 | `messages.entityProperties` | 楼层数 / Floors、建筑高度 / Building height、楼层 / Floor、标高 / Elevation、层高 / Storey height、面积 / Area、类型 / Type |
| 房间顶牌的默认副标题 | 取 `area` 属性 | 同上 |
| 没有名字、也没有 URL 的点位图层名 | `messages.pointLayerName` | 点位 / Points |
| 内置影像、叠加层预设的显示名 | 预设的 `label`（`LocalizedText`），用 `localize(preset.label, locale)` 取 | 各预设两种语言都有 |

`viewer.locale`、`viewer.messages` 是生效的语言和文字。属性名是实体 `properties` 的键：选择器和样式规则里要用当前语言的名字（`[面积>20]` 或 `[Area>20]`）。服务商署名（attribution）保持服务商要求的原文；输入数据里认的字段别名（"经度""名称"等）与语言无关。

**错误**：SDK 主动抛出的错误都是 `TerraViewError`：`message` 是英文（给日志和开发者看），`code` 稳定、可以据此翻译或处理，`details` 带上相关的值。用 `isTerraViewError(err, code?)` 判断。

| `code` | 何时 | `details` |
| --- | --- | --- |
| `imagery-unreachable` | 底图影像累计 3 次请求失败（每个影像源一次；`viewer.events` 的 `error`，`source: 'imagery'`；高级 API 另有 `globe.onImageryError`、`globe.imageryError`） | `provider`、`reason` |
| `terrain-unreachable` | 地形瓦片累计 3 次构建失败（每个地形源一次；`error` 事件，`source: 'terrain'`；`globe.terrainError`）。失败的瓦片保留原来的网格，之后退避重试 | `source`（地形源名称）、`reason` |
| `tileset-load-failed` | 3D Tiles 的根 tileset 加载失败（图层的 `error` 事件、`layer.error`；`viewer.events` 的 `error`，`source: 'tileset'`）。之后单个瓦片的失败只记日志，由库重试 | `url`、`reason` |
| `terrain-format-unsupported` | quantized-mesh 的 layer.json 格式不认识 | `format` |
| `terrain-projection-unsupported` | quantized-mesh 不是 EPSG:4326 | `projection` |
| `ion-asset-not-terrain` | Cesium ion 资产不是地形 | `assetId`、`type` |
| `building-invalid` | 建筑文档校验失败（`parseBuildingDoc`、`indoor.add`） | `path`（如 `$.floors[0].height`） |
| `building-already-loaded` | 同一 id 的建筑重复加载 | `id` |
| `points-empty` | 点位数据里没有可用的点（`message` 带第一条解析告警） | 无 |
| `geojson-invalid` | GeoJSON 无法识别（`addGeoJson`） | 无 |
| `option-invalid` | `GeoViewer.create` 的必填项缺失或类型不对（`container` 要是元素，`imagery` 要是影像源）；在创建渲染器之前检查。`localScene.enter` 的区域不合法、`addSplats` 缺 `position` 或缺 `url` / `data` 时也同步抛出 | `option`、`expected` |
| `splat-load-failed` | 高斯泼溅文件下载失败（网络错误、HTTP 状态；图层的 `error` 事件、`layer.error`；`viewer.events` 的 `error`，`source: 'splats'`） | `url`、`reason` |
| `splat-invalid` | 文件损坏，或不是高斯泼溅文件（如普通点云的 PLY、被截断的文件、没有可画的泼溅） | `format`、`reason` |
| `splat-format-unsupported` | 认不出的格式，或不支持的变体（压缩 PLY、ASCII PLY、SPZ 5 以上） | `format` |

图层异步加载失败时，`Tiles3DLayer`、`GeoJsonLayer`、`PointLayer`、`SplatLayer` 的 `error` 事件带上错误（`{ message, error }`），可以照样按 `code` 处理。网络错误（`HTTP 404` 等）和第三方库的错误照原样抛出，不包装（高斯泼溅图层例外：它在 Worker 里下载，失败统一包成 `splat-load-failed`）。演示应用把 code 译成中文的写法见 `demo/ui/errors.ts`。

**统一监听**：`viewer.events.on('error', ({ source, error, layer }) => …)` 收到上面所有加载失败（`ViewerError`）：`source` 是 `imagery` / `terrain` / `tileset` / `geojson` / `points` / `splats`，图层的失败带 `layer`。图层自己的 `error` 事件照常触发，两处选一处处理即可。

### 1.7 加载状态

`viewer.loadState`（`LoadState`，截至上一帧）：

| 字段 | 含义 |
| --- | --- |
| `globe` | 地球瓦片正在请求和排队的数量（地形、影像、叠加层）；地球隐藏时为 0 |
| `tilesets` | 正在绘制的 3D Tiles 图层里排队、下载、解析中的瓦片数（`Tiles3DLayer.pending`，根 tileset 加载中算 1） |
| `layers` | 还在加载数据的 GeoJSON、点位、高斯泼溅图层数 |
| `pending` | 以上三项之和 |
| `idle` | 没有待加载的内容，并且屏幕上的地球瓦片都显示着自己的影像（不是放大的祖先影像）。影像源已报告不可达时，不再等它 |

事件：`load-progress`（`loadState` 变化时，每帧最多一次）、`idle`（`idle` 变为 true 时；之后每轮加载结束都会再触发，启动时即使没有要加载的也触发一次）。等画面加载完再截图：

```ts
viewer.events.on('idle', () => {
  const png = viewer.captureFrame().toDataURL();
});
```

`idle` 只看网络和解码：建筑模型的加载不在其中。楼层和设备的 glTF 模型在楼层第一次显示时才加载（[indoor-bim.md](agents/indoor-bim.md) §5.4），要等它们就 `await building.modelsLoaded(entity)`。

### 1.8 帧率、功耗与静止超采样

画面静止时也按显示器刷新率每帧渲染，开销不小：实测（RTX 40 系列独显、1920×1080）地球静止约占 0.4–0.6 个 CPU 核，建筑场景 0.8–1.3 个核，GPU 每秒忙 100–230 毫秒；集显笔记本、4K 和高刷新率屏幕更高。所以 viewer 默认在画面**安静 1 秒后**：

1. **静止超采样**（默认开）：接下来的十几帧把相机错开不到一个像素（Halton 序列）再画，逐帧平均，得到比 MSAA 更平滑的边缘、更稳的细线和纹理（有 MSAA 时 16 帧，没有时 32 帧，约 0.3–0.5 秒画完）；
2. **然后停止重画**，画面保持在超采样后的结果，直到有变化。这期间 viewer 仍按 `idleFrameRate`（默认每秒 10 次）更新状态、检查变化，但不画帧，GPU 基本空闲；
3. 有变化立刻恢复全帧率的实时画面，再安静 1 秒后重新超采样。

关掉超采样（`supersampling: false`）时，安静的画面按每秒 10 帧重画（原来的空闲降帧）。实测（RTX 40 系列笔记本独显、无头 Chrome、WebGPU、1920×1080，100% 为一个核）：地球静止时 CPU 由每秒 10 帧的 14% 降到 6.9%，建筑场景由 27% 降到 7.9%；每帧都画时分别约 40–57%、80–126%。

| 项 | 说明 |
| --- | --- |
| `GeoViewerOptions.idleFrameRate`、`viewer.idleFrameRate` | 安静时每秒更新几次，默认 10（关掉超采样时也就是每秒画几帧）。0 表示不降帧、每帧都画，**也不做静止超采样**（画面永远不算静止）；其他值限在 10–60（低于 10 时省电不稳定，按时间推进的运动也会变慢） |
| `GeoViewerOptions.supersampling`、`viewer.supersampling` | `true` / `false` 或 `{ enabled, samples }`。`enabled` 默认 true；`samples` 是一幅静止画面平均的帧数，4–64，默认有 MSAA 时 16、没有时 32（`low` 档或 `antialias: false`）。只读：`sampleCount`（屏幕上的画面已平均了几帧）、`converged`（已画完、不再重画）。改 `samples` 时屏幕上的画面接着补帧或直接保持；关掉时释放历史缓冲。类型 `Supersampling`、`SupersamplingOptions` |
| 什么算"有变化" | 相机运动（手势、飞行、动画、惯性、环绕，包括从代码发起的）；加载未完成（`loadState.idle` 为 false）；地球影像淡入、地形渐变、3D Tiles 细节层级淡入淡出、注记淡入淡出；层级切换、选中、悬停；图层增删；尺寸变化；场景开关（`lighting` 等）、`viewer.date` 改变、调色；`timeMultiplier` 不为 0、云层漂移、闪烁的描边（这几样一直在动，画面永远不静止）。从代码做的改动也算，在下一个动画帧（约 16 ms）就恢复：实体的 `setStyle` / `visible` / `levelOpacity` / `refreshTransform()`、建筑模型加载完成或卸载、`indoor.showLabels` / `expandFloors`、天气包的 `clouds.set()`、3D Tiles 图层的 `visible` / `heightOffset`、GeoJSON 图层的 `visible` / `setStyle` / `setLabelStyle`、叠加图层（`viewer.overlays`）的增删和属性、点位图层的 `visible` / `setStyle` / `setCluster`、`viewer.effects` 与 `entity.effects`。另外每次更新都直接比较相机矩阵、画布尺寸、地球瓦片、色调映射和瓦片调试开关，绕过控制器改了相机也能发现 |
| 输入本身不算变化 | 容器上的指针、滚轮、键盘只让 viewer 按全帧率更新 1 秒（及时响应），不丢掉已超采样的画面：鼠标在静止画面上移动、点在空白处都不会让画面先变糙再变细。输入引起的变化（相机动了、悬停换了对象、选中）照常算变化 |
| 分几帧做完的工作 | 点位顶牌每帧最多建 200 个、顶牌放置：做完之前保持全帧率更新（它们是 DOM，不影响画面是否静止） |
| 云层（`terra-viewer/weather`） | 天气包作为扩展声明 `frameRate`：可见且在漂移时画面一直在变，不做超采样；按它在屏幕上的漂移速度决定帧率（每帧移动不超过约 1.5 px）：整球视角仍是 10 帧，离地 1500 km 左右约 30 帧，更低时每帧都画。体积云（§1.13）同理按风速和最近的云的距离：6 m/s 时云底下 1 km 约 4 帧/秒、云层里约 14 帧/秒；`windSpeed: 0` 时云不动，画面可以静止 |
| `viewer.requestRender()` | 立刻按实时画面重画，并保持全帧率至少 1 秒，之后重新超采样。经 SDK API 做的改动 viewer 都能发现（见上）；**绕过 SDK 直接改 three 对象时必须调用**，例如往 `viewer.scene` 加了对象、改了其中对象的位置或材质、直接改了 `renderer` 的设置：画面已静止时，不调用的话改动要等下一次别的变化才出现（关掉超采样时最多晚 100 ms） |
| 自己做动画的宿主 | 在 `viewer.scene` 里有自己逐帧变化的对象（风扇转动、自定义着色器动画）时，在自己的动画循环里每帧调用 `requestRender()`，或设 `idleFrameRate: 0`；不需要全帧率的动画注册扩展（`viewer.addExtension({ update, frameRate })`，§1.16）声明自己的帧率，安静时按它刷新 |
| 动态特效 | `terra-viewer/effects` 有在动的图层时按 `fx.frameRate`（默认 30）刷新，画面不静止；`fx.paused = true` 后照常静止（§1.16） |
| 截图 | `captureFrame()`、`navigation.screenshot()` 在画面已超采样且之后没有变化时，直接输出超采样的画面（不重画场景）；否则画一帧实时画面 |
| 容器不可见 | 容器滚出视口或 `display: none` 时完全不画（`IntersectionObserver`），回到视口立刻恢复。这期间加载不推进，`idle` 事件也不会触发 |
| 统计 | `stats.throttled`：当前按安静帧率更新；`stats.still`：画面已超采样完、不再重画；`stats.samples`：屏幕上的画面平均了几帧（实时画面为 0）；`stats.fps` 是每秒实际画的帧数（静止时为 0）。`frame` 事件在每次更新后触发，静止时也按安静帧率触发（不画帧），`stats.still` 为 true |

标签页隐藏时浏览器本来就会停掉动画帧；动画帧停了 2 秒以上再恢复时（切回标签页、电脑唤醒），viewer 重画一次，不依赖画布还保留着之前的画面。

做法（[roadmap.md](agents/roadmap.md) §0.2"P3.3 落地"）：每个样本用 `camera.setViewOffset` 平移亚像素，场景和描边、发光的遮罩一起平移；色调映射和描边之后的画面按 1 / (n + 1) 的权重混合进一张半精度历史缓冲（结果就是前 n 帧的平均），再显示到画布。第一帧不平移，所以开始超采样时画面没有跳变。没有用 three 的 `TRAANode`：它的速度缓冲在 GPU 上用 float32 乘 ECEF 矩阵，地球尺度上误差达到米级，而且历史永远不收敛到简单平均。历史缓冲（画布大小 × 8 字节，1920×1080 约 16 MB）在第一次超采样时分配，计入 `viewer.memory.framebuffers`。

### 1.9 描边、发光、调色与后期处理

每帧都经过后期管线（`viewer.postProcessing`，路线图 M3.1）：场景先画进 viewer 自己的 HDR 渲染目标，再跑启用的效果，最后一个全屏 pass 做色调映射并输出到画布。没有效果启用时，它做的事和 three 的 `renderer.render` 自己做的一样（开了色调映射的渲染器本来就先画进 HDR 目标再全屏输出），没有额外开销。

描边和发光是两个内置效果，只在有对象用到时才运行：

| 项 | 说明 |
| --- | --- |
| `entity.effects` / `entity.setEffects({ outline, glow, glowColor })`、`EntitySet.setEffects` | 实体的描边样式名（`'select'` / `'hover'` / `'alarm'` 或自定义）和发光强度（0..1）。覆盖实体和它下面正在显示的内容（楼层连同房间、设备；合批设备只描它自己那一个实例）。`setEffects` 合并，字段给 `null` 清除 |
| `indoor.selectOutline` / `indoor.hoverOutline` | 选中、悬停用的描边样式（默认 `'select'` / `'hover'`，`null` 关闭；建筑悬停不描边）。选中期间顶替实体自己的描边，取消后还原。**原来的选中 / 悬停改的是自发光颜色，现在不改实体的材质和样式** |
| `viewer.effects.set(object, effects)` | 给加进 `viewer.scene` 的 three.js 对象设描边 / 发光（对象可见时才画，`null` 移除）；`get`、`clear`。只画普通网格（实例化网格按单个几何画） |
| `viewer.effects.defineOutline(name, { color, hiddenColor, fill, pulse })` | 定义或替换描边样式：边的颜色；被遮挡部分的颜色（透视显示，不给就只描可见部分）；可见表面的染色 0..1；闪烁周期（秒）。内置 `select`（蓝，透视，染色 0.18）、`hover`（浅蓝）、`alarm`（红，透视，1.2 s 闪烁），见 `BUILTIN_OUTLINES` |
| `viewer.effects.outlineWidth` | 描边宽度，CSS 像素，1–6（默认 2） |
| `viewer.effects.glowStrength` / `glowRadius` | 发光光晕的强度（默认 1）和扩散（0..1，默认 0.5）。发光颜色默认取描边样式的颜色，没有描边时为白色 |

**调色**（`viewer.colorGrading`，类 `ColorGrading`；创建时 `GeoViewerOptions.colorGrading`）：

| 项 | 说明 |
| --- | --- |
| `exposure` | 色调映射前的亮度倍数，0.1–4，默认 1（就是渲染器的 `toneMappingExposure`，不增加 pass） |
| `contrast` | 以中灰为中心的对比度，0–2，默认 1 |
| `saturation` | 饱和度，0（灰度）–2，默认 1 |
| `set(options)`、`reset()`、`options` | 改其中几项（超出范围的夹到范围内，无效值忽略）、回到中性、读当前值 |
| `COLOR_GRADING_PRESETS` | `neutral`（默认，不改画面）和 `vivid`（对比度 1.05、饱和度 1.1：大屏上影像和模型不发灰），如 `viewer.colorGrading.set(COLOR_GRADING_PRESETS.vivid)`。类型 `ColorGradingOptions` |

对比度和饱和度是一个 `display` 阶段的效果（名为 `grading`，在描边之前，所以描边颜色仍和给定的一致），只在其中一项不为 1 时运行，默认不增加开销；数值是 uniform，调节时不重编着色器。

**层级切换过渡**（`viewer.levelTransition`，高级）：进出建筑、切换楼层等会改变显示内容的层级切换，先在 GPU 上截下当前画面和深度，之后 `duration` 毫秒（默认 450，0 关闭）内把它按深度重投影到飞行中的相机、叠在新画面上溶解：消失的外壳、楼层留在原处淡去，地面不会出现错开的两层。`reproject = false` 时退回整屏溶解（不跟随相机）。它是 display 阶段的 `transition` 效果（调色之后、描边之前）；做法和代价见 [indoor-bim.md](agents/indoor-bim.md) §7.1，过渡期间的显存（1080p 约 31 MB，结束即释放）计入 `viewer.memory.framebuffers`。原来盖在画布上的 `.tv-crossfade` 元素已经去掉。

做法：被标记的网格单独再画一遍到小的遮罩里（与场景深度比较，分出可见和被遮挡的部分），描边在色调映射之后叠加（颜色和给定的一致），发光用 three 的 `BloomNode` 模糊遮罩后加到场景上。实体自己的材质不变，合批设备不拆批。闪烁的样式在用时让 viewer 保持全帧率（§1.8）。代价：有描边时每帧多一次只含被标记网格的绘制和一次全屏边缘搜索（高分屏上在半分辨率做）；有发光时再加遮罩和 bloom 的几个半分辨率 pass。显存计入 `viewer.memory.framebuffers`。

自定义效果（高级）：实现 `PostEffect`（`name`、`stage: 'linear' | 'display'`、`order`、`active`、`graphVersion`、`build(input, inputs)`，可选 `attachments`、`prepare(frame)`、`animating`、`gpuBytes`、`dispose`），用 `viewer.postProcessing.add(effect)` 注册。`linear` 效果在色调映射之前（光照类：泛光、AO、调色），`display` 效果在之后（描边、叠加层）；同一阶段按 `order` 从小到大。`attachments` 声明需要场景额外输出的 MRT 附件（如 `{ normal: normalView }`），只在该效果启用时写；节点图只在启用的效果、`graphVersion` 或色调映射变化时重建。静止超采样期间 `prepare(frame)` 拿到的 `frame.camera` 带着该样本的亚像素平移，效果自己的 pass 用它画就会和场景对齐（不要跨帧缓存它的矩阵）；会自己动的效果设 `frameRate`（在动时每秒至少几帧）或 `animating`（全帧率），画面就不会被当成静止。不要给场景材质设 `material.mrtNode`：带自己 MRT 的材质在任何渲染目标里都会替换输出（拾取缓冲也是）。

### 1.10 光照、空气透视与楼层环境光遮蔽

**光照跟随大气**（路线图 M3.5）：`viewer.lighting = true`（按 `viewer.date` 的真实太阳）时，照亮建筑、设备和 3D Tiles 的灯光来自地球用的同一个大气模型：

| 灯光 | 来源 |
| --- | --- |
| 太阳（平行光） | 颜色是视点处（进入建筑时取建筑锚点，否则取相机正下方的地面）的太阳透射率，强度 π：白色朝阳面反射出的颜色就是透射率，和地球瓦片的直射项一致。正午约 (0.94, 0.87, 0.77)，太阳高度 6° 时约 (0.57, 0.28, 0.09)，日落后为 0 |
| 天光（`LightProbe`，二阶球谐） | 上半球是单次散射的天空亮度，下半球是被太阳和天空照亮的地面（反照率 0.2）。正午朝上的面约得到 (0.07, 0.14, 0.27) × 反照率，竖直的墙因为有地面反光约 (0.16, 0.20, 0.26) |
| 夜间补光 | 半球光只在夜里保留一点（强度 0.25，白天为 0），室内仍看得清 |

太阳转过 0.1° 或视点移动 500 m 才重算一次（CPU 约 0.3–0.8 ms）。不开光照时（默认的地图模式）仍是相机上方的头灯加固定半球光，与原来相同。

**空气透视**：建筑（程序生成的和楼层、外壳、设备的 glTF）、合批设备、3D Tiles 的材质都带上了与地球瓦片相同的空气透视（大气模型沿视线积分，按 `viewer.atmosphere` 开关），城市尺度上远处的模型和周围地面一起变淡，不再比地面"更清楚"。它是共享的 `outputNode`（逐像素，100 m 以内跳过，所以室内没有开销）。视线最多积分到椭球面下 0.5 km（`AERIAL_GROUND_DEPTH_KM`）：远处 3D Tiles 的粗网格是平面拼成的，面片中部可以比椭球面低几十公里，积分到那里会把面片画成带彩色环的暗斑。宿主自己加进场景的模型不受影响。

**楼层环境光遮蔽**（路线图 M3.4，`viewer.indoor.ambientOcclusion`，类 `FloorOcclusion`；创建时 `GeoViewerOptions.ambientOcclusion`）：楼层地面沿墙根、柜体和桌子周围柔和变暗，墙面底部随高度淡出。默认开。

| 项 | 说明 |
| --- | --- |
| `enabled` | 开关。关掉时所有楼层去掉 AO 并释放贴图 |
| `configure({ intensity, radius, height, texelSize, maxResolution })` | `intensity` 完全遮挡处变暗多少，0..1（默认 0.6，立即生效，不重新烘焙）；`radius` 变暗的范围，米（默认 0.9）；`height` 离地多高以内的东西算遮挡物，米（默认 1.8）；`texelSize` 烘焙的目标纹素大小，米（默认 0.08）；`maxResolution` 贴图长边的纹素上限（默认按显存档位 512 / 1024 / 1024 / 2048）。只改给出的字段，超出范围的夹到范围内 |
| `options`、`bakedFloors`、`bytes`、`bakedFor(floor)` | 当前设置、已烘焙的楼层数、贴图字节数（也计入 `viewer.memory.buildings`）、某层的烘焙结果（`BakedOcclusion`：`texture`、`grid`、`bytes`） |

楼层**第一次显示时**烘焙一次（GPU 上画一张俯视遮挡图再做两次可分离滤波，主线程 3–7 ms，结果读回成一张单通道贴图），之后只是材质里多采样一次贴图，不增加每帧的 pass；楼层模型加载 / 卸载、楼层上的设备显隐或移动（`entity.visible`、`refreshTransform()`）之后，改动稳定 250 ms 再重新烘焙。做法、哪些网格接收和投射见 [indoor-bim.md](agents/indoor-bim.md) §5.6。

### 1.11 日照阴影与透明顺序无关混合

**日照阴影**（路线图 M3.9，`viewer.shadows`，类 `SunShadows`；创建时 `GeoViewerOptions.shadows`，`true` / `false` 或 `SunShadowOptions`）：`viewer.lighting = true` 且太阳在地平线以上时，建筑和设备投下阴影，落在建筑自身、设备、地球地面、3D Tiles 和展台背景上。默认按显存档位开（`low` 关）。

| 项 | 说明 |
| --- | --- |
| `enabled` | 开关。开关一次会让带光照的材质（建筑、设备、3D Tiles）重编一次着色器；关掉时释放阴影图 |
| `intensity` | 完全背阴处去掉多少直射阳光，0..1（默认 0.85）。天光和夜间补光不受影响 |
| `softness` | 阴影边缘的柔化宽度，阴影图纹素数，0.5–4（默认 1.5） |
| `maxDistance` | 离相机多远以内画阴影，米（默认 2000） |
| `mapSize` | 阴影图边长，512–4096 的 2 的幂（默认按档位：2048，`ultra` 4096）；每纹素 4 字节，2048 为 16 MB，计入 `viewer.memory.shadows` |
| `configure(options)`、`options` | 改其中几项（超出范围的夹到范围内）、读当前设置 |
| `active`、`texelSize`、`bytes` | 上一帧是否画了阴影、阴影图一个纹素多少米（清晰度）、阴影图字节数 |
| `invalidate()` | 下一帧重画阴影图。经实体改动建筑（显隐、样式、移动、模型、层级切换、楼层展开）时 viewer 自己会做；直接改了建筑网格时调用 |

一张正交阴影图沿太阳光线看过去，每帧按"建筑包围盒 ∩ 视锥"重新适配范围：在楼外看是整栋楼加它的影子，进到楼里只剩相机附近的部分，纹素随之变小（示例办公楼 2048 图约 2.6–3.7 cm）。范围的中心按纹素对齐、边长按 2^(1/4) 一档量化，相机移动时影子边缘不抖。阴影图只在范围变了或建筑内容变了时重画（只画建筑树，示例楼约 40–120 次绘制），静止和超采样期间不重画。透明的东西（玻璃幕墙、窗、层级里半透明的兄弟房间）不投影，阳光能透过窗户照进室内；被层级隐藏的楼层也不投影，所以进入某层时那一层是"揭开屋顶"的样子。

接收方读同一个共享节点：带光照的材质经太阳光的 `shadow.shadowNode` 只削弱直射光；地球瓦片乘在自己的直射项上；无光照的 3D Tiles（倾斜摄影，光照已烘在贴图里）和展台背景按阴影整体变暗一半左右。坐标精度：阴影坐标是逐对象在 CPU 上用 float64 算好的"阴影矩阵 × 对象矩阵"作用在局部坐标上，ECEF 大数不进 GPU。没有用 three 的 `SunLight`（级联阴影）：它在着色器里用 float32 世界坐标乘阴影矩阵，地球尺度上误差约半米，而且是给单个大场景用的，建筑尺度上一张适配好的图更清楚。做法和规则见 [roadmap.md](agents/roadmap.md) §0.2"P3.6 落地"。

**透明顺序无关混合（OIT）**（`viewer.transparency`，类 `Transparency`；创建时 `GeoViewerOptions.transparency`）：

| 项 | 说明 |
| --- | --- |
| `orderIndependent` | 建筑和设备的透明表面改用加权混合 OIT（McGuire–Bavoil，同 three 的 `OITPassNode`）：玻璃外壳、窗、半透明房间互相叠加时与绘制顺序无关，转动视角时不会因为排序变化而跳变。默认只在 `ultra` 档位开 |
| `supported` | 当前后端能否使用（WebGPU 能；WebGL 后端不能和多重采样的场景共享深度，保持按距离排序） |
| `active` | 上一帧是否有表面走了 OIT |
| `set(options)` | 改设置 |

代价：被标记的透明表面从场景 pass 拿出来，单独画进两张与场景目标同样多重采样的缓冲（RGBA16F 权重和 + R8 透射率，每像素每样本 9 字节，1280×720、4x MSAA 约 41 MB；1920×1080 约 93 MB），在第一次有这类表面要画时分配，计入 `viewer.memory.framebuffers`；后期图最前面多一次合成。实测 1280×720 进入房间（兄弟房间半透明）时 GPU 1.0 → 1.6 ms。只处理建筑和设备的网格；宿主自己加进场景的透明物体、云、注记照旧排序。加权混合是近似：很多层高不透明度的表面叠在一起时颜色会偏淡，适合玻璃和半透明淡化这类低不透明度的场合。

### 1.12 局部场景（沙盘）

`viewer.localScene` 只显示地球上的一块区域（园区到城区，直径不超过 100 km）：区域内的地形、影像、贴地矢量和 3D Tiles 照常分级加载，区域外不绘制、不加载；边缘一圈土层侧壁，背景换成展台天空，相机围着区域活动。它是地球场景的子模式，与建筑层级独立。规范见 [local-scene.md](agents/local-scene.md)。

```ts
await viewer.localScene.enter({ region: { type: 'circle', center: [116.39, 39.91], radius: 3000 } });
viewer.localScene.enter({ region: { type: 'rectangle', west: 7.96, south: 46.55, east: 8.07, north: 46.62 }, walls: false });
viewer.localScene.enter({ region: { type: 'tileset', layer }, globe: 'hide' }); // 只看一个倾斜摄影数据集
await viewer.localScene.exit(); // 默认飞回进入前的视点
```

| 项 | 说明 |
| --- | --- |
| `enter(options)` | 进入或换区域（再次调用即换区域、改选项）；飞行和区域外淡出都完成时 resolve。区域不合法时同步抛 `option-invalid`（`details.option = 'region'`），状态不变 |
| `region` | 圆（`center` 度、`radius` 米，20 m–50 km）、矩形（`west / south / east / north` 度）、多边形（`coordinates` 度，单环、不自交，超过 64 个顶点自动抽稀）或 `{ type: 'tileset', layer }`（图层包围盒在地面的投影）。不能跨反子午线，|纬度| ≤ 84° |
| `outside` | `'hide'`（默认）不画不加载；`'dim'` 压暗去饱和，照常显示和加载（后期效果，不裁剪、无侧壁） |
| `walls` | 默认 `true`（沙盘侧壁）；`false` 为悬浮地块（隐形侧壁，裁口露出背景）；对象 `{ depth, color, edge }`：底面在边界最低点以下多深（米，默认区域直径的 2%，30–1000）、土色、顶边亮线 |
| `background` | `'studio'`（默认）、`'space'`（保留星空和大气）或颜色 |
| `globe` | `'clip'`（默认）；`'hide'` 在局部场景期间隐藏地球（数据自带地面时用，退出时恢复） |
| `camera` | `fit`（进入时飞到总览，默认 true）、`heading` / `pitch`（度，默认当前航向、-35）、`constrain`（活动范围，默认 true）、`margin`（视线可越出区域的距离，占半径的比例，默认 0.25）、`maxRangeScale`（最远距离 = 总览距离 × 它，默认 2） |
| `transition` | 区域外淡出 / 淡入的秒数（默认 0.8，0 立即） |
| `exit({ restoreView })` | 退出；`restoreView: false` 留在原地 |
| `fit(duration?)`、`set(options)`、`contains(lon, lat)`、`active`、`region`（`ResolvedRegion`）、`events`（`enter`、`exit`） | 回到总览；只改外观 / 相机 / 过渡；判断位置（度）；状态；事件 |

局部场景中：拾取（含拾取缓冲）、`surfaceHeight`、防入地在区域外分别落空、返回侧壁底面高度；锚点在区域外的顶牌、注记、建筑隐藏；双击区域外回到总览（`interaction` 上 `tag: 'local-scene'`），`navigation.home()` 回到总览；云层隐藏。相机的活动范围是通用的 `controller.bounds`（`CameraBounds`，高级），不开局部场景也能用。

### 1.13 天气：雾、阴天、雨雪与云

天气在子路径入口 `terra-viewer/weather`（`dist/weather.js`，约 108 KB / gzip 33 KB，带一个生成云噪声的 Worker；类型在 `dist/types/weather/`）。不 import 它的宿主不增加体积，也没有云、雾和雨雪。它和特效包一样只经 `terra-viewer` 的公共 API 接进 viewer（扩展、后期效果、场景里的网格、太阳遮挡图、雾与天空遮盖，见 §1.16 的扩展接口）。0.3.0 之前云在主入口（`viewer.clouds`、`GeoViewerOptions.clouds`），升级见 CHANGELOG。规划见路线图 M4.10（一期：本节的全部；以后：积雪与湿地面、闪电、雷达数据驱动等）。

```ts
import { weatherKit } from 'terra-viewer/weather';

const weather = weatherKit(viewer); // 每个 viewer 一个（WeakMap），重复调用返回同一个；viewer.dispose() 时一起释放
weather.set({ preset: 'rain' }, { duration: 5 }); // 5 秒过渡到雨天
weather.set({ visibility: 800, wind: { speed: 10 } }); // 在当前天气上改几项，立即生效
weather.clouds.set({ volumetric: { thickness: 4000 } }); // 云的其他设置仍归宿主
```

一个**天气状态**统一驱动云、雾与能见度、阴天变暗、雨雪和风：预设填满所有字段，同时给的字段覆盖预设；省略的字段保持原值。不调用 `set` 时天气是关的：没有雾和雨雪，云完全由宿主经 `clouds` 管理（只用云的宿主照旧）。

| 成员（`WeatherKit`） | 说明 |
| --- | --- |
| `set(options, transition?)` | 改天气（`WeatherOptions`，见下表）。`transition.duration`：秒，默认 0（立即）；过渡中再 `set` 从当前画面出发。未知预设抛 `TerraViewError`（`option-invalid`） |
| `get()` | 最近一次设的天气（`ResolvedWeather` 副本；过渡中是目标）；没设过为 null |
| `transitioning` | 是否在过渡中 |
| `events` | `change`（`{ weather, duration }`，每次 `set`）、`settled`（`{ weather }`，过渡结束） |
| `time` / `paused` | 天气时钟（秒，雨雪的运动来自它；可写）；`paused = true` 让雨雪停在原处，画面可以静止并超采样（云按自己的风继续动） |
| `frameRate` | 雨雪下落时画面安静下的帧率，10–60，默认 30（`DEFAULT_WEATHER_FRAME_RATE`） |
| `clouds`（`CloudLayer`） | 云壳与体积云（见本节后半）。`set` 之后，云的显示、云量、云底、厚度、密度和风由天气在过渡时写入；其余设置（透明度、纹理、阴影等）仍归宿主 |
| `dispose()` | 从 viewer 移除云、雨雪，关掉它设的雾和天空遮盖；`viewer.dispose()` 时自动调用 |

`WeatherOptions`（单位都是米、米/秒、度；不合法的值被丢弃或夹紧）：

| 字段 | 说明 |
| --- | --- |
| `preset` | `clear` 晴、`cloudy` 多云、`overcast` 阴、`rain` 雨、`storm` 暴雨、`snow` 雪、`fog` 雾、`haze` 霾（`WEATHER_PRESETS`，各字段的值用 `weatherPreset(name)` 读） |
| `cloudCover` | 云量 0–1：云的覆盖率；超过约 0.5 开始阴天变暗（`viewer.skyCover`），0.95 以上全阴 |
| `precipitation` / `precipitationType` | 降水强度 0–1（0 无）/ `'rain'` \| `'snow'`；雨雪切换时两种粒子交叉淡化 |
| `visibility` | 近地面的气象能见度（米，黑色目标对比度降到 2 % 的距离）；`Infinity` 无雾 |
| `fogHeight` | 雾的密度每升高多少米降到 1/e（低值是贴地的雾）；`Infinity` 为均匀的雾 |
| `fogVisualScale` | 只改画面上的雾浓度（0–4），加载仍按 `visibility` 放宽 |
| `fogAlbedo` / `fogTint` | 散射占消光的比例 0–1（0.9 白雾，低值是灰霾）/ 散射光的颜色（线性 RGB 0–1，霾偏黄） |
| `wind` | `{ speed, heading }`：近地风速（0–60 m/s）和去向（自北顺时针）；体积云、雨雪共用，过渡时按速度矢量插值（转向经过无风，不绕圈） |
| `cloudBase` / `cloudThickness` / `cloudDensity` | 体积云的云底（椭球高）、厚度、密度倍数；雨雪在云底以下显示，相机升到两倍云底高度时淡出 |

天气是近地的：相机离地 20–60 km 时雾淡出，高空看地球是晴的；雨雪只在云底附近及以下显示。进入建筑的楼层以下（`environmentState.indoors`）时雾和雨雪在 0.4 秒内淡出，返回时淡入。雾的参考高度跟随相机下方的地面（1.5 秒的滞后，越过悬崖不跳变）。

**雨雪**是 linear 阶段、排在体积云之后的后期效果（`precipitation`，order −40）：相机周围一个盒子里的粒子（雨盒 44 × 44 × 28 m，雪 28 × 28 × 18 m）固定在世界里，走过雨里会穿过雨滴，而不是带着雨走；按相对相机的速度拉成短线（开车冒雨时雨线变长、斜向镜头），不足一像素宽时加宽并按比例降低不透明度，贴近镜头、盒子边缘、场景深度之后淡出，用天空和太阳的光照（阴天变暗）并加上 viewer 的雾。盒子之外是两层环绕相机的雨幕（32 m、75 m，逐像素画在场景更远的地方）。粒子数 = 档位预算（`viewer.gpu.weather.particles`：low 4,000 / medium 16,000 / high 32,000 / ultra 64,000）× √强度。代价：一次实例化绘制（WebGPU、RTX 40 系、1600×900：整帧 CPU 约 2 ms 不变）、一张画布大小的 RGBA16F 目标（1080p 约 16 MB，下雨时才分配，计入 `viewer.memory.framebuffers`）。不进拾取、阴影和透明排序。

**雾与天空遮盖是主入口的钩子**，天气包按天气状态设置它们，宿主不用天气包也可以直接用（高级）：

| 成员 | 说明 |
| --- | --- |
| `viewer.fog`（`AtmosphereFog`） | `set(Partial<FogOptions>)`、`get()`、`active`；`pictureVisibility`（画面上的能见度，米）。雾按指数高度分布、沿视线闭式积分：建筑、设备、3D Tiles（空气透视）、地球瓦片、天空与星空、体积云、高斯泼溅都被它衰减并蒙上雾的散射光（天光 + 太阳的 Henyey-Greenstein 相函数；地图模式下是中性灰）。默认关（能见度无穷），关时画面与没有这个钩子逐像素相同 |
| `FogOptions` | `visibility`（米，默认 `Infinity`）、`height`（能见度所在的椭球高，米）、`scaleHeight`（米，默认 400，`Infinity` 均匀）、`albedo`（默认 0.9）、`anisotropy`（0–0.95，默认 0.6）、`tint`、`visualScale`（只改画面，0–4）、`strength`（0–1，画面与加载一起淡入淡出）、`undulation` / `undulationScale` / `drift`（雾层高度按噪声起伏：米、特征尺寸米、图案平移米）；默认值 `FOG_DEFAULTS` |
| `viewer.skyCover` | 0–1：不画云的阴天。直射阳光让位于漫射光（建筑、地面、3D Tiles 的太阳光和天光探针随之变化），天空和远处的霾变灰，日轮隐去；默认 0 |
| `fogAlong(dir, distance)`、`mediumUniforms` | 着色器里给没有片元位置的东西（光线步进）加雾：返回 `{ transmittance, radiance }`，在 `Fn` 里调用 |
| `extinctionForVisibility(m)` / `visibilityForExtinction(β)` | Koschmieder 换算：β = 3.912 / 能见度 |

**加载随能见度放宽**：雾里看不见的东西不必精细。地球瓦片的屏幕误差按到相机的雾透过率放宽（最多 6 倍，几乎看不见的瓦片不细化），3D Tiles 的远处放宽叠加一个按消光系数的高斯衰减。这只跟 `visibility` 走，`visualScale` 不影响；能见度 1 km 时实测地球瓦片数约降到三分之一。

#### 云与体积云

| 成员（`weather.clouds`，`CloudLayer`） | 说明 |
| --- | --- |
| `set(CloudOptions)` / `getOptions()` / `visible` | `CloudOptions`：`visible`（默认 false）、`coverage`（0–1，默认 0.5）、`opacity`（默认 0.9）、`speed`（向东漂移，经度°/秒，默认 0.5）、`height`（云壳高度，米，默认 10,000）、`fadeHeights`（默认 [60 km, 500 km]）、`textureUrl`（等距圆柱云图，null 为程序噪声）、`volumetric`（见下表） |

远看是覆盖全球的云壳，相机降到约 300 km 以下时过渡到体积云：立体的积云层，可以从地面仰望、飞进云里、从云上俯瞰，云被山体和建筑挡住；开光照时在地面、建筑、3D Tiles 上投下云影。两者共用 `visible` 和 `coverage`，体积云的天气跟随云壳的密度（从太空看到的云团处，底下是成片的积云）。规范见 [volumetric-clouds.md](agents/volumetric-clouds.md)。

```ts
weather.clouds.set({ volumetric: { bottom: 1200, thickness: 3000, windSpeed: 10, windHeading: 90 } });
weather.clouds.set({ volumetric: false }); // 只要云壳
```

`CloudOptions.volumetric`（`true` / `false` 是 `{ enabled }` 的简写，或 `VolumetricCloudOptions`；默认值 `VOLUMETRIC_CLOUD_DEFAULTS`，`weather.clouds.getOptions().volumetric` 读当前值）：

| 项 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | 按档位（`low` 关） | 近地时画体积云 |
| `bottom` | 1500 | 云底，米（椭球高，0–15,000） |
| `thickness` | 2500 | 云层厚度，米（200–10,000） |
| `windSpeed` | 6 | 风速，米/秒（0–60）；0 时云静止，画面可以静止并做超采样 |
| `windHeading` | 60 | 云移动的方向，度，自北顺时针 |
| `density` | 1 | 光学密度倍数（0.1–4） |
| `shadows` | true | 开光照时投下云影（只削弱直射阳光，与日照阴影同一个接收节点）：天气包把它设为 viewer 的太阳遮挡图（`viewer.shadows.occlusion`），太阳光的 `castShadow` 随之打开，带光照的材质重编一次 |
| `fadeHeights` | [100 km, 300 km] | 相机高度 [以下全显, 以上隐藏]；云壳在 60–500 km 之间淡入 |
| `maxDistance` | 80,000 | 视线进入云层后最多走多远，米（10–200 km），远处逐渐变薄 |

不合法的值被丢弃或夹紧（`normalizeVolumetricOptions`）。进入局部场景、或建筑周围什么都不画（展台背景）时不画体积云；拾取不受云影响。

代价：后期里的光线步进，分辨率至多画布的一半（按档位 16 万–100 万像素，见 `GpuProfile.clouds`），每帧只追其中四分之一的像素，其余靠按云距离、相机运动和风重投影的历史补齐。实测（WebGPU、RTX 40 系）：真机 Chrome 1920×889 下整帧多 0.4–1.2 ms，各视角都保持 60 FPS；其中追踪约 0.6 ms（`high`，1080p），时域合成、云影图不到 0.05 ms（[volumetric-clouds.md](agents/volumetric-clouds.md) §10）。显存在第一次显示时分配：噪声 1 MB、天气图 1 MB、云影图 0.25–4 MB、历史与追踪目标（1080p 约 16 MB），计入 `viewer.memory.framebuffers`。噪声体在一个 Worker 里生成（约 0.5 s，整页一次，生成完即关闭），之前不画体积云。有风时画面一直在变：按最近的云在屏幕上的移动速度要最低帧率（§1.8）。
### 1.14 高斯泼溅（3DGS）

`viewer.addSplats(options)` 把一个 3D 高斯泼溅场景（`.ply`、`.splat`、`.spz`）放到地球上：文件在 Worker 里下载和解码，按显存档位的预算取舍，锚定在给定的经纬度，用 three.js 自带的 `GaussianSplat` 绘制（WebGPU 计算着色器排序，WebGL 后端在 CPU 上排序）。规范、数据格式和分期见 [splats.md](agents/splats.md)。

```ts
const layer = viewer.addSplats({
  url: 'https://example.com/scene.spz',
  position: { longitude: 116.39, latitude: 39.91 }, // 不给 height：站在地面上
  heading: 30, // 度，自北顺时针
  scale: 1, // 每个文件单位多少米
});
layer.events.on('ready', () => layer.flyTo());

viewer.interaction.on('click', (e) => {
  if (e.kind === 'splats') console.log(e.splats.name, e.cartographic);
});
```

| 选项（`SplatLayerOptions`） | 说明 |
| --- | --- |
| `url` / `data` / `format` / `name` | （`url`、`data` 二选一必填，都没有时 `addSplats` 同步抛 `option-invalid`）文件地址，或文件的字节（`ArrayBuffer`，交给 Worker 后在主线程失效）；`format`（`'ply' \| 'splat' \| 'spz'`）只在内容和名字都判断不出时需要；`headers`、`credentials` 用于下载 |
| `position`、`heightReference` | 必填（放进实体坐标系的图层除外：`level.position`）。经纬度（度）和高度（米）。`'ground'`：高度从地面算（`viewer.surfaceHeight`，随地形 / 3D Tiles 加载跟随）；`'ellipsoid'`：椭球高。默认：不给 `position.height` 时贴地，给了按椭球高 |
| `heading`、`pitch`、`roll`、`scale` | 度；heading 自北顺时针，pitch 绕东轴（正值抬起北侧），roll 绕北轴（正值抬起西侧）；`scale` 是每个文件单位的米数（训练结果没有真实尺度） |
| `upAxis` | 文件里哪边朝上：`'-y'`（默认，3DGS / COLMAP：Y 朝下、Z 朝前）、`'+y'`（glTF、多数 SPZ 4）、`'+z'`。文件里没有记录，方向不对时换一个 |
| `pivot` | 放在 `position` 上的点：`'bottom'`（默认，场景底面中点）、`'center'`、`'origin'`（文件原点）或文件坐标 `[x, y, z]`。"场景"不含离群的泼溅（每轴两头各去掉 `boundsTrim`，默认 1%） |
| `opacity`、`brightness` | 0–1；亮度在线性光下相乘（默认 1） |
| `maxSplats`、`maxShDegree` | 最多保留的泼溅数和球谐阶数（0–3）；默认按档位 `viewer.gpu.splats`：50 万 / 0 阶（`low`）、150 万 / 1 阶、300 万 / 2 阶、600 万 / 3 阶（`ultra`），WebGL 后端不超过 60 万。超出的按"不透明度 × 尺寸"从小到大舍去 |
| `crop` | 只显示盒子或球内的泼溅（`SplatCrop`），坐标是图层本地坐标：X 东、Y 北、Z 上（未转 heading）、文件单位、原点在枢轴 |
| `minScreenSize`、`fadeDuration` | 场景在屏幕上的半径小于它（像素，默认 3）时不画，到两倍时淡入；加载后的淡入毫秒数（默认 400） |
| `showIndoors`、`pickable` | 进入建筑后是否仍显示（默认否，随 3D Tiles 一起隐藏；绑定了层级的图层不看它）；是否参与拾取（默认是） |
| `level` | 绑定到层级（`SplatLevelOptions`，见下文"层级绑定"）：`entity`、`show`、`entityOpacity`、`position` / `follow`、`pickEntity` |
| `load` | `'eager'` 立即加载，`'lazy'` 第一次显示时才加载。默认：绑定了层级的 `'lazy'`，否则 `'eager'` |

| `SplatLayer` | 说明 |
| --- | --- |
| `ready`、`error`、`progress`、`loading`、`preload()`、`stats` | 状态（`loading`：正在下载或解码；懒加载的图层在第一次显示前既不 `ready` 也不 `loading`，`preload()` 让它提前开始）；`stats`（`SplatLayerStats`）：格式、文件里的泼溅数与球谐阶数、加载和绘制的数量、文件大小、解码耗时 |
| `events` | `ready`（`{ sphere, stats }`）、`error`（`{ message, error }`）、`progress`（`{ loaded, total }` 字节）、`change`（画面会变）、`moved`（位置变了） |
| `placement`、`setPlacement(部分字段)`、`ellipsoidHeight`、`upAxis` | 读、改摆放（`SplatPlacement`：经纬度、高度及其基准、三个角、缩放）；枢轴的椭球高；轴向（可改） |
| `level`、`setLevel(选项 \| null)`、`pickEntity` | 层级绑定：读（`level.position` 是此刻在实体坐标系里的位置）、改、解除（留在原地）；拾取是否归到实体 |
| `visible`、`opacity`、`brightness`、`crop`、`minScreenSize`、`pickable` | 显示设置。改 `crop` 会在 CPU 上过滤并重新上传（每百万泼溅几十毫秒）：在控件松开时设 |
| `boundingSphere`、`localBounds`、`localToWorld(p)` | 场景在世界坐标里的包围球（不含离群泼溅）；本地坐标里的盒子（裁剪的起点）；本地坐标 → ECEF |
| `flyTo({ heading, pitch, duration })` | 飞到能看全场景的位置（默认当前航向、俯仰 −25°） |
| `raycast(ray, { minOpacity, maxDistance })` | 世界坐标射线上的第一个"表面"（`SplatHit`）：沿射线累积的不透明度达到 `minOpacity`（默认 0.5）处，稀薄的漂浮物会被穿过 |
| `active`、`gpuBytes` | 此刻是否在画；显存估算（每个泼溅 60 字节，球谐另加） |

**层级绑定**（`level`）：泼溅图层可以挂到层级树的一个节点上（建筑、楼层、房间、设备），由所在层级决定显隐，实体自己的模型在它显示时可以让位。层级树仍只有一棵，泼溅不自成层级；通用机制和设计理由见 [indoor-bim.md](agents/indoor-bim.md) §6.5，细节见 [splats.md](agents/splats.md) §7.1。

```ts
// 三层的室内实景：进入三层时才加载、显示；模型隐去，但房间照常可以点选、悬停、进入
viewer.addSplats({ url: 'F3.spz', level: { entity: 'F3', position: [0, 0, 0], entityOpacity: 0 } });
// 外立面实景：在楼外显示（建筑的默认），位置用经纬度
viewer.addSplats({ url: 'shell.spz', position: { longitude, latitude }, level: { entity: building } });
// 已经摆好的图层绑到楼层并跟随它；读回楼层内坐标
layer.setLevel({ entity: floor, follow: true });
console.log(layer.level.position);
```

| `SplatLevelOptions` | 说明 |
| --- | --- |
| `entity` | 实体或它的 id（按 id 可以早于建筑加载）；不写表示地球 |
| `show` | `'inside'`（该层级及其下级；楼层、房间、设备的默认）、`'outside'`（在它之外且它可见；建筑的默认）、`'current'`、`'entity'`（跟随实体显隐）、`'always'`，或函数 `({ entity, current, relation, visible }) => boolean` |
| `entityOpacity` | 图层显示且已加载时，实体及其下级模型的不透明度 0–1（默认 1）。0：看不见，但仍被拾取、描边、带顶牌 |
| `position` | 枢轴在实体坐标系里的位置（米）：建筑本地坐标、楼层内坐标（房间、构件同楼层）、或相对设备。给了它，图层跟着实体移动（贴地、楼层展开），`heading` / `pitch` / `roll` 相对该坐标系，不再需要经纬度 |
| `follow` | 没给 `position` 时：把当前的地理位置原样转进实体坐标系并从此跟随（默认 false：只绑显隐） |
| `pickEntity` | 点到图层算点到实体（默认 true）：`e.kind === 'splats'` 且 `e.entity` 是绑定的实体，泼溅后面若是它内部的实体则报那个更细的 |

建筑文档里可以直接声明：任何元素的 `splats: [{ uri, position, rotation, scale, upAxis, pivot, show, entityOpacity, … }]`（`SplatRef`，[建筑数据制作手册](building-data-manual.md) §4.10），加载建筑时自动建成绑定的图层，移除建筑时一并移除。3D Tiles 图层有同样的 `level` 选项（`LevelBindingOptions`，只绑显隐与模型不透明度）；宿主自己的对象用 `viewer.indoor.bindings.bind(对象, 选项, { onChange })`。

要点：

- **拾取与事件**：`viewer.pick` / `pickAt` 的结果里 `source` / `kind` 可以是 `'splats'`（`SurfacePick.splats`、`splatIndex`，`PickInfo.splats`、`event.splats`）。泼溅不在 GPU 拾取缓冲里，每次拾取对图层发一条 CPU 射线（BVH，约 0.01–0.1 ms）。相机的滚轮缩放、右键环绕同样能落在泼溅上。
- **遮挡**：泼溅不写深度。它被地形、3D Tiles、建筑正确遮挡，但自己不挡顶牌（`occlusion`）和后画的透明物体。
- **颜色**：按 sRGB 转成线性后和场景一起色调映射、调色，与倾斜摄影的照片纹理同样对待；不受光照和阴影影响。
- **局部场景**：区域外的图层整层隐藏（按场景中心判断），不裁切。
- `viewer.splatLayers` 是图层列表，`viewer.removeSplats(layer)` 移除并释放显存；`viewer.events` 的 `splats-changed` 在增、删、加载完成或失败时触发。`viewer.memory.splats` 是各图层显存之和。
- SPZ 4 的 Zstandard 解压用 three.js 自带的 `three/addons/libs/zstddec.module.js`（在主线程，按需加载），其余解码都在 Worker 里。

### 1.15 瓦片持久缓存

默认关闭：SDK 只有在宿主要求时才使用浏览器存储。开启后，下载过的瓦片文件（底图影像、`viewer.overlays` 的栅格叠加层、地形）保存在本机 IndexedDB，跨天、离线时直接从本机读取，不再下载：

```ts
const viewer = await GeoViewer.create({
  container,
  imagery,
  terrain: AWS_TERRARIUM,
  persistentCache: true, // 或 { maxBytes, maxAgeDays, imagery, terrain, name }
});

viewer.globe.setPersistentCache(false); // 运行时开关（已存的瓦片留在库里）
const cache = viewer.globe.persistentCache; // 关闭时为 null
const { bytes, count } = await cache.usage();
await cache.clear();
```

| 选项（`PersistentCacheOptions`） | 默认 | 说明 |
| --- | --- | --- |
| `maxBytes` | 512 MB | 保存的瓦片文件总字节上限，超出时先删最久没用过的（删到上限的 90%） |
| `maxAgeDays` | 30 | 保存超过这么多天的瓦片重新下载 |
| `imagery` / `terrain` | true / true | 分别控制影像（含栅格叠加层）和地形是否进缓存；服务条款不允许缓存的那一类关掉 |
| `name` | `'terraview-tiles'` | IndexedDB 数据库名。同名的 viewer、同源的页面共用一个缓存和一个上限 |

- 存的是服务器返回的压缩文件（PNG、JPEG、WebP、quantized-mesh），按"影像源或地形源的 `id` + 层级行列"索引，换了 `id` 就是另一份缓存。影像源要提供 `requestBlob`（`XYZImageryProvider` 有；自定义源没有它就不经缓存），缓存里的文件用 `createImageBitmap(blob, { premultiplyAlpha: 'none' })` 解码。
- 先查缓存、再按域名排队（`maxRequestsPerHost`），命中不占连接。空闲时的下一级影像预取也写进这个缓存，而不是只进浏览器的 HTTP 缓存。
- 打不开数据库（浏览器不支持、隐私模式、被禁用）时什么都不做，照常从网络加载；写入超出浏览器配额时先腾出一半空间再试一次，还不行就停止写入（控制台警告一次）。
- `persistentCache.hits` / `misses` 是本页主线程上的计数（影像和叠加层；地形在 Worker 里查，不计入）。浏览器在存储紧张时可能清掉整个源的数据，需要更可靠时由宿主调用 `navigator.storage.persist()` 申请。
- 规则和实测见 [tile-loading.md](agents/tile-loading.md) §6.1。

### 1.16 动态特效（`terra-viewer/effects`）

扫描、围墙、飞线、流光、全局泛光和风格滤镜在子路径入口 `terra-viewer/effects`（`dist/effects.js`，约 60 KB / gzip 18 KB；类型在 `dist/types/effects/`）。不 import 它的宿主不增加体积。它只经 `terra-viewer` 的公共 API 使用 viewer（库构建里 `terra-viewer` 和 three 都是 external），所以页面上只有一份 viewer 和 three；用法见使用手册[动态特效](guide/animated-effects.md)。

```ts
import { effectKit } from 'terra-viewer/effects';

const fx = effectKit(viewer); // 每个 viewer 一个（WeakMap），重复调用返回同一个；viewer.dispose() 时一起释放
const scan = fx.addScan({ type: 'radar', center: [116.39, 39.99], radius: 800 });
scan.set({ period: 2 });
fx.bloom.set({ enabled: true });
fx.lut.set({ table: 'tech' });
```

| 成员（`EffectKit`） | 说明 |
| --- | --- |
| `addScan(ScanOptions)` → `ScanLayer` | `type`：`circle`（扩散圈）/ `radar`（雷达）/ `line`（扫描线）/ `height`（高度扫描）；`center`（`[经度°, 纬度°]` 贴地或 `[经度°, 纬度°, 椭球高 m]`）、`radius`（m）、`color`（默认 `#38d6ff`）、`intensity`（默认 2）、`period`（秒，默认 3、雷达 4；0 静止）、`phase`（0..1）、`width`（m，默认半径的 12%（circle）/ 20%（line）、高度范围的 1/6（height））、`rings`（circle 1–4，默认 1；radar 0–8，默认 4）、`sweep`（radar 拖尾角，度，默认 70）、`heading`（line 前进方向，度，自北顺时针，默认 90）、`range`（height 的 `[下, 上]`，m，相对中心，默认 `[0, 120]`）。同时最多画 16 个 |
| `addWall(WallOptions)` → `WallLayer` | `positions`（≥ 2 个点）、`closed`（默认 false）、`height`（m，默认 40）、`color`、`intensity`（默认 1.5）、`pattern`（`rise` / `flow` / `glow`，默认 `rise`，`WALL_PATTERNS`）、`period`（秒，默认 2）、`bands`（rise 条纹数，默认 3）、`spacing`（flow 亮段间距，m，默认 200）。`layer.mesh` 是它的网格 |
| `addFlyLines(FlyLinesOptions)` → `FlyLineLayer` | `lines: { from, to, color? }[]`、`arc`（弧顶高度占长度的比例，默认 0.2）、`maxArc`（m，默认 600 000）、`period`（秒，默认 2.5）、`trail`（拖尾占比 0..1，默认 0.3）、`width`（CSS 像素，默认 2）、`base`（底色亮度 0..1，默认 0.15）、`color`、`intensity`（默认 2） |
| `addFlowLines(FlowLinesOptions)` → `FlowLineLayer` | `lines: { positions, color? }[]`、`speed`（m/s，默认 60；0 静止）、`spacing`（m，默认 300）、`trail`（m，默认 120）、`lift`（贴地点抬高，m，默认 2）、`width`（默认 3）、`base`（默认 0.2）、`color`、`intensity` |
| `layers`、`remove(layer)`、`clear()`、`dispose()` | 图层列表；移除并释放一个 / 全部；释放特效包（移除扩展、后期效果和 `root`） |
| `bloom`（`SceneBloom`） | `set({ enabled, strength, radius, threshold, smoothing })`、`get()`、`enabled`。默认关闭；`strength` 0.8，`radius` 0..1 默认 0.4，`threshold`（线性亮度）默认 1，`smoothing` 默认 0.4 |
| `lut`（`ColorLut`） | `set({ table, intensity })`、`get()`。`table`：`'tech'` / `'night'` / `'mono'`（`LUT_PRESETS`，32³ RGBA8，128 KB，用到时才生成）、宿主的 `Data3DTexture`（显示空间、红色最快、线性过滤；不由特效包释放）或 `null`（关闭，默认）；`intensity` 0..1 |
| `time`、`paused`、`frameRate` | 特效包的时钟（秒，所有动画相位由它算出，可设）；暂停全部动画；在动时要求的帧率，10–60，默认 30 |
| `root` | `viewer.scene` 里放围墙和线的组 |

各图层（`EffectLayer`）共有：`id`、`kind`、`name`、`visible`、`shown`（可见且所在层级显示它）、`animated`、`options`、`set(options)`（合并，其余不变；设为 `undefined` 的恢复默认值；扫描换 `type` 时，从没给过的选项取新类型的默认值，如雷达的 `period` 4、`rings` 4）、`level` / `setLevel(LevelBindingOptions | null)`（经 `viewer.indoor.bindings` 绑到层级，同 `addSplats({ level })`）、`events`（`change`）、`dispose()`。选项不合法时抛 `TerraViewError`（`option-invalid`，`details.option` 是选项路径）。

| 方面 | 规则 |
| --- | --- |
| 扫描怎么画 | 一个 `linear` 阶段的后期效果（`order` -75，局部场景压暗之后、体积云和发光之前）：按场景深度还原每个像素的观察坐标，乘每个扫描的"观察 → 扫描东北天"矩阵（CPU 上 float64 计算，ECEF 大数不进 GPU），按类型算亮度后加到画面上。不改材质，地形、3D Tiles、建筑、设备都被扫到；天空不画。高斯泼溅不写深度，扫描落在它背后的表面上；透明表面上是它背后表面的扫描 |
| 围墙与线 | `viewer.scene` 里的网格，加法混合、不写深度、与场景深度比较，按 `regionMaskNode()` 裁剪到局部场景区域。线是屏幕空间的条带（宽度按像素，越过相机的线先截到近平面）。不进拾取缓冲，点击穿过它们 |
| 贴地 | 没给高度的点用 `viewer.surfaceHeight`；墙每 15 m、流光每 20 m 一个采样点，飞线只取两端的地面再插值。结果不可靠时 0.4 s 后重取，可靠后每 2 s 复查一次（地形变精细），变化超过 0.3 m 才重建网格（换一份新几何、释放旧的），并发 `change` 事件、重画一帧 |
| 动画 | 相位在 CPU 上按 `cyclePhase(time, period)` 算好（流光的位移按 `speed × time` 对 `spacing` 取模），着色器看不到大的时间值 |
| 帧率 | 有可见的、在动的图层且没暂停时，特效包作为扩展声明 `frameRate`（默认 30），画面不进入静止，安静时也按这个帧率画；暂停、只有静止的图层或全部隐藏时撤销，画面照常静止并超采样（§1.8） |
| 泛光与滤镜 | 泛光是 `linear` 阶段（`order` 90）的 three `BloomNode`，对超过 `threshold` 的线性亮度起作用（不同于 `viewer.effects` 的选择性发光）；风格滤镜是 `display` 阶段（`order` 10，调色之后、描边之前）的 `Lut3DNode`。关闭时都不运行；泛光的显存（半分辨率的亮部图和 5 级模糊）计入 `viewer.memory.framebuffers` |
| 代价 | 扫描：每像素一次深度采样，加上每个扫描几十条指令；墙和线：每个图层一次绘制 |

**扩展接口**（高级，特效包和天气包就是用它们接进 viewer 的）：

| 项 | 说明 |
| --- | --- |
| `viewer.addExtension(ext)` / `removeExtension(ext)`、`ViewerExtension` | `update?(dt)`：每次帧更新（交互、拾取更新之后、画之前）调用，`dt` 秒（最多 0.25），返回 `true` 等于 `requestRender()`；`frameRate?`：在动时需要的帧率，每个动画帧读取，大于 0 时画面不静止、安静时至少按它刷新（最多 60）；`beforeRender?()`：每个要画的帧（实时帧和超采样样本，不含停住的静止帧）在日照阴影图之后、场景 pass 之前调用，用来画场景要读的自有贴图（天气包的天气图、云影图），帧外渲染（截图、层级截帧）不调用；`dispose?()`：`viewer.dispose()` 时按注册的逆序调用（`removeExtension` 不调用） |
| `PostEffect.frameRate` | 后期效果启用且自己在动时需要的帧率，优先于 `animating`（`animating` 要求全帧率） |
| `viewer.environmentState`、`EnvironmentState` | 这一帧的环境，viewer 在扩展的 `update` 之前算好：`cameraHeight`（米，椭球高）、`lighting`、`sunDirection`（真实太阳的单位向量，ECEF，关光照时也有）、`sunColor` 与 `skyLight`（视点处的太阳光颜色和天光 9 个球谐系数，线性 RGB，只在开光照时有，否则 null）、`localScene`（局部场景已进入）、`studioBackdrop`（建筑站在展台背景上）。只读，对象复用 |
| `viewer.shadows.occlusion`、`SunOcclusionMap` | 太阳遮挡图：一层在地面以上的东西（云）挡掉多少直射阳光。`texture`（红通道是透过率，1 为全透）、`worldToMap`（世界 → (u, v, 椭球高 m)，CPU float64）、`strength`（0–1，这一帧 0 表示没有）、`bottom` / `top`（层的上下界，米）。设了就打开太阳光的 `castShadow`（带光照的材质重编一次），viewer 每次渲染前读它的字段绑定（所以拥有者可以原地改字段、在 `beforeRender` 里画贴图）；只在开光照时起作用，与日照阴影同一个接收节点 |
| `atmosphereUniforms`、`aerialScatteringAlong(dir, distance)`、`ScatteringResult`、`shIrradiance(sh, x, y, z)` | 大气：共享的大气 uniform（每个 viewer 渲染前重写，只读）、沿视线的空气透视散射（TSL，体积云用它给云加大气）、球谐系数在某个法向上的辐照度（CPU） |
| `regionMaskNode()` | 局部场景的共享裁剪遮罩，设为 `material.maskNode` 后宿主自己的材质也按区域裁剪（读 `positionLocal`，即 `positionNode` 改动之前的位置）；没开局部场景时恒为真 |

## 2. 约定

- **坐标**：世界坐标是 ECEF，单位米，+Z 指向北极。公共 API 的经纬度用度，高度是 WGS84 椭球高（米），航向自北顺时针（度），俯仰向下为负（度）。带 `Vector3` 的参数是 ECEF 点。
- **事件**：各对象的 `events` 是 `EventEmitter`，`on(type, handler)` 返回取消函数。
- **相机**：不要直接改 `viewer.camera` 的位姿，用 `setView` / `flyTo` / `viewer.navigation` / `controller.playAnimation`，否则手势打断不了，也不触发按需更新。
- **API 分级**：§3 每项都标了级别。
  - **稳定**：不加标记。0.x 期间也尽量不破坏，破坏时记入 CHANGELOG。
  - **高级**：源码和声明里标 `@advanced`。给扩展和调试用，直接接触引擎对象（`viewer.renderer` / `scene` / `camera` / `globe` / `pickBuffer` / `levelTransition` 等）或暴露实现细节；次版本可以改，不预先废弃。
  - **内部**：不从包入口导出，公开对象上的内部成员（`@internal`）也不出现在类型声明里。JavaScript 宿主仍能在运行时访问它们，但随时可能变。

## 3. 导出清单

"级别"一列见 §2：没写的都是稳定。一个类经 viewer 的成员使用时（如 `viewer.indoor`），级别指通过这个成员的用法；类里只给 viewer 自己调用的方法是内部，不在声明里。

### 3.1 viewer

| 导出 | 用途 | 级别 |
| --- | --- | --- |
| `GeoViewer` | 总入口。`GeoViewer.create(options)` 创建；`setView` / `getView` / `flyTo` / `flyToTarget` / `flyToBBox` / `flyToSphere` / `flyToEntity` / `resetNorth`；`startAutoOrbit` / `stopAutoOrbit` / `playIntro`；`addTileset` / `addGeoJson` / `addPoints` / `addSplats` 及对应的 `remove*`，列表 `tilesets` / `vectorLayers` / `pointLayers` / `splatLayers`；`pick` / `pickAt` / `pickCartographic` / `pickFeature`、`highlightFeature` / `highlightedFeature`；3D Tiles 要素 `pickTileFeature`、`highlightTileFeature` / `highlightedTileFeature`（§3.3）；`surfaceHeight`；`loadModel`；`captureFrame`；开关 `atmosphere` / `lighting` / `showStars` / `showGlobe` / `indoorBackdrop`，时间 `date` / `timeMultiplier`；`ellipsoid`；`dispose` | 稳定 |
| `viewer.renderer`、`viewer.scene`、`viewer.camera` | three.js 的渲染器、场景、相机（定位 DOM、投影坐标、加自己的对象）。不要直接改相机位姿（§2） | 高级 |
| `ViewerEffects`（`viewer.effects`）、`ObjectEffects`、`OutlineStyle`、`BUILTIN_OUTLINES` | 三维对象的描边与发光、描边样式、宽度与光晕（§1.9） | 稳定 |
| `ColorGrading`（`viewer.colorGrading`）、`ColorGradingOptions`、`COLOR_GRADING_PRESETS` | 曝光、对比度、饱和度（§1.9） | 稳定 |
| `Supersampling`（`viewer.supersampling`）、`SupersamplingOptions` | 静止超采样：开关、样本数、`sampleCount` / `converged`（§1.8） | 稳定 |
| `SunShadows`（`viewer.shadows`）、`SunShadowOptions` | 日照阴影：`enabled`、`intensity`、`softness`、`maxDistance`、`mapSize`、`configure`、`active` / `texelSize` / `bytes`、`invalidate`（§1.11） | 稳定 |
| `Transparency`（`viewer.transparency`）、`TransparencyOptions` | 透明顺序无关混合：`orderIndependent`、`supported`、`active`（§1.11） | 稳定 |
| `PostPipeline`（`viewer.postProcessing`）、`PostEffect`、`PostFrame`、`PostInputs`、`PostStage` | 后期管线与自定义效果（§1.9；`PostEffect.frameRate` 见 §1.16） | 高级 |
| `viewer.addExtension` / `removeExtension`、`ViewerExtension` | 每帧更新、声明帧率、随 viewer 释放的扩展（§1.16） | 高级 |
| `viewer.levelTransition` | 层级切换过渡：上一帧按深度重投影、随相机飞行溶解（`duration` 毫秒，0 关闭；`reproject`，§1.9）；类型 `LevelTransition` 不从入口导出 | 高级 |
| `GeoViewerOptions`、`ViewPosition`、`TargetView`、`SphereFlightOptions`、`SurfacePick`、`FeaturePick` | 创建参数、视点与拾取结果类型 | 稳定 |
| `viewer.events`（`ViewerEvents`） | 帧统计、图层增删、点位单击，加载失败 `error`（`ViewerError`、`ViewerErrorSource`，§1.6）、加载进度 `load-progress` 与 `idle`（§1.7） | 稳定 |
| `viewer.loadState`（`LoadState`） | 还有什么在加载（§1.7） | 稳定 |
| `viewer.info`（`RendererInfo`）、`viewer.stats`（`FrameStats`；绘制数和三角形数只算场景 pass，不含后期和拾取）、`viewer.memory`（`MemoryReport`，`buildings` 含建筑模型和楼层 AO 贴图，`shadows` 是阴影图，`splats` 是高斯泼溅图层）、`viewer.gpu`（`GpuProfile`）、`viewer.locale`、`viewer.messages` | 后端与适配器、帧耗时、显存估算、档位预算、语言与文案 | 稳定 |
| `viewer.canvas` | 渲染用的 canvas | 稳定 |
| `viewer.snapshot()`、`ViewerSnapshot` | 诊断快照：后端、帧统计、显存、加载状态、视点、地球、3D Tiles、高斯泼溅、室内（AO、剔除）、后期效果与透明混合、灯光、阴影，纯 JSON 值（路线图 M5.1） | 高级 |
| `viewer.idleFrameRate`、`viewer.requestRender()`、`stats.throttled` / `still` / `samples` | 安静时降帧、静止后停画与唤醒（§1.8） | 稳定 |
| `GlobeCameraController`（`viewer.controller`） | 手势开关（`enablePan` / `enableRotate` / `enableTilt` / `enableZoom` / `enableKeyboard`）、`zoomBy` / `orbitBy`、`playAnimation`、环绕巡航；[camera-controller.md](agents/camera-controller.md) | 稳定 |
| `LocalScene`（`viewer.localScene`）、`LocalSceneOptions`、`LocalSceneRegion`、`LocalSceneWallOptions`、`LocalSceneCameraOptions`、`LocalSceneEvents`、`LocalRegion`、`ResolvedRegion`、`MAX_REGION_DIAMETER` / `MAX_REGION_VERTICES` / `MIN_REGION_RADIUS` | 局部场景（沙盘）：只显示一块区域、侧壁、展台背景、相机范围（§1.12） | 稳定 |
| `regionMaskNode` | 局部场景的共享裁剪遮罩，宿主材质的 `maskNode`（§1.16） | 高级 |
| `CameraBounds`（`viewer.controller.bounds`） | 相机活动范围：视线不离开区域、最远距离、落空时的枢轴与参考地面；[camera-controller.md](agents/camera-controller.md) §3.6 | 高级 |
| `NavigationControls`（`viewer.navigation`）、`AUTO_ROTATE_DEFAULTS`、`INTRO_DEFAULTS` | 放大缩小、转向、2D/3D、回到初始视角、自动旋转、全屏、截图；[intro-and-navigation.md](agents/intro-and-navigation.md) | 稳定 |
| `InteractionManager`（`viewer.interaction`） | `on(type, handler, { selector, tag, priority, once })`、`off`、`pause`；类型 `InteractionEvent`（`event.tileFeature()`：指针下的 3D Tiles 要素，§3.3）、`ListenerOptions`、`PauseScope`、`PickInfo` | 稳定 |
| `PickBuffer`（`viewer.pickBuffer`）、`GpuPick`、`PickTarget`、`PickBufferOptions` | GPU 拾取缓冲；改了签名看不到的东西后调用 `invalidate()`。拾取本身用 `viewer.pick` / `pickAt` | 高级 |
| `SurfaceHeight`、`SurfaceSample`、`SurfaceSource`、`SurfaceHeightOptions` | `viewer.surfaceHeight(lon, lat)` 的结果类型（地形或可见 3D Tiles 的高度，带可信度） | 稳定 |
| `getHeadingPitch`、`lookAtHeadingPitchRange`、`orientationFromHeadingPitch`、`cameraDirection` / `cameraUp` / `cameraRight` | 相机数学（弧度） | 高级 |

### 3.2 globe

| 导出 | 用途 | 级别 |
| --- | --- | --- |
| `ImageryProvider`、`XYZImageryProvider`、`EquirectangularImageryProvider`、`DebugImageryProvider` | 底图影像源；自定义源实现 `ImageryProvider` | 稳定 |
| `IMAGERY_PRESETS` / `findImageryPreset`、`OVERLAY_PRESETS` / `findOverlayPreset` | 内置底图与叠加层预设；显示名是 `label`（`LocalizedText`），见 §1.6 | 稳定 |
| `PersistentCacheOptions`、`PersistentTileCache`、`TileStoreUsage` | 瓦片持久缓存的选项、`globe.persistentCache` 的类型、用量（§1.15） | 稳定 |
| `TerrainSource`、`AWS_TERRARIUM`、`mapboxTerrain`、`maptilerTerrain`、`cesiumIonTerrain`、`quantizedMeshFromLayerJson` | 地形源。`maxRequestsPerHost`（可选）：每个域名同时最多几个下载，HTTP/1.1 的服务设 6（`AWS_TERRARIUM` 已设），与同域名的影像共用这个上限；`quantizedMeshFromLayerJson` 的选项里也可以给 | 稳定 |
| `RasterOverlay`、`OverlayCompositor`（`viewer.overlays`） | 半透明栅格叠加层：`addRaster` / `removeRaster` / `setOpacity` / `setVisible` / `move` / `rasterLayers`。地球调用的合成接口（`version`、`hasContent`、`isCurrent`、`requestOverlay`）是高级 | 稳定 |
| `Globe`（`viewer.globe`）、`GlobeOptions`、`GlobeStats` | 四叉树地球：`setImagery` / `setTerrain`、`imageryProvider` / `terrainSource` / `terrainExaggeration`、`onImageryError` / `imageryError` / `terrainError`（§1.6；稳定的做法是 `viewer.events` 的 `error`）、`stats`、`gpuBytes`、加载调参（`maxScreenSpaceError` 等）、持久缓存（`persistentCache`、`setPersistentCache`，§1.15）、`getHeight`（只看地形，弧度；贴地用 `viewer.surfaceHeight`）、调试（`setWireframe`、`freeze`）；[tile-loading.md](agents/tile-loading.md) | 高级 |
| `tileDebugUniforms`、`refreshTileMaterials` | 瓦片着色器的调试开关（页面上所有 viewer 共用） | 高级 |

### 3.3 3D Tiles

`Tiles3DLayer`（`viewer.addTileset(options)` 的返回值；选项里的 `level`（`LevelBindingOptions`）把它绑到层级节点，如某栋楼自己的倾斜摄影 `{ entity: 'office-a', show: 'outside' }`、进楼也保留的 `{ show: 'always' }`，见 §1.14"层级绑定"；不绑时进入建筑随 `indoor.hideTilesetsIndoor` 隐藏）：`visible`、`errorTarget`、`heightOffset`、`events`（`ready`、`error`、`change`：有瓦片加载完成，或设了 `visible` / `heightOffset`；`moved`：设了 `heightOffset`）、`ready` / `error`、`pending`（排队、下载、解析中的瓦片数）、`memory`。来源 `TilesetSource`：`url` / `ion` / `google`。预算见 [gpu-memory.md](agents/gpu-memory.md)。级别：稳定。

**要素拾取与属性**（`TileFeature`、`FeatureHighlightStyle`，稳定）：

```ts
viewer.interaction.on('click', (e) => {
  const f = e.tileFeature(); // 指针下的要素：{ layer, id, table, properties, point, object }，没有时为 null
  viewer.highlightTileFeature(f, { color: '#ffd23f', opacity: 0.5 }); // null 清除
});
const f = viewer.pickTileFeature(clientX, clientY); // 不在监听里时
```

| 项 | 说明 |
| --- | --- |
| 要素编号（`id`） | `EXT_mesh_features` 的要素编号属性（`_FEATURE_ID_n`）和隐式编号（顶点序号），b3dm 的 `_BATCHID`，i3dm 的实例序号。编号只在一块瓦片的内容里唯一。**要素编号纹理不读**：库读纹理要自建一个 WebGL 渲染器，3D Tiles 保持只用 WebGPU |
| 属性（`properties`、`table`） | `EXT_structural_metadata` 的属性表（`table` 是表名，没有名字时是类名），或 b3dm / i3dm 的批量表（`table: 'batch'`）；没有属性时为空对象、`table` 为 null。属性纹理、属性属性（property attributes）不读 |
| 代价 | `event.tileFeature()` 第一次调用时按该事件拾取时的相机发一条 CPU 射线，之后缓存；不调用就没有开销（悬停仍走 GPU 拾取缓冲）。WebGL 后端同样可用 |
| 高亮 | 把该要素的三角形复制一份、半透明叠在拾取到的瓦片网格上（默认 `#ffd23f`、50 %），不改瓦片材质。整页同时只高亮一个要素；那块瓦片被卸载或换成别的细节层级时高亮随之消失（`highlightedTileFeature` 变为 null），移除图层也会清除。点云（pnts）没有三角形，只能拾取不能高亮 |

实现与规则见 [tile-loading.md](agents/tile-loading.md) §7.1。

3D Tiles 接收建筑的日照阴影（§1.11）：有光照的瓦片材质经太阳光削弱直射，无光照的（倾斜摄影）在阴影里整体变暗；瓦片本身不投影。

### 3.4 高斯泼溅

`SplatLayer`（`viewer.addSplats(options)` 的返回值）、`SplatLayerOptions`、`SplatLevelOptions`、`SplatLayerEvents`、`SplatLayerStats`、`SplatPlacement`、`SplatHit`、`SplatCrop`、`SplatBounds`、`SplatFormat`（`'ply' | 'splat' | 'spz'`）、`SplatUpAxis`、`SplatPivot`、`SplatShDegree`；档位预算 `SplatQuality`（`viewer.gpu.splats`）。用法见 §1.14，规范见 [splats.md](agents/splats.md)。级别：稳定（`layer.group` 是高级）。

### 3.5 矢量

`GeoJsonLayer`（`viewer.addGeoJson`）、`GeoJsonLayerOptions`、`VectorStyle`、`LabelStyle`、`DEFAULT_VECTOR_STYLE`、`DEFAULT_LABEL_STYLE`、`FeatureHit`、`LayerSummary`；`lonLatToMerc` / `mercToLonLat`。级别：稳定。

### 3.6 顶牌与点位

| 导出 | 用途 | 级别 |
| --- | --- | --- |
| `MarkerManager`（`viewer.markers`）、`Marker`、`MarkerOptions` | HTML 顶牌：`add({ element, position, ... })`、`remove`；遮挡 `occlusion: 'none' \| 'hide' \| 'fade'` | 稳定 |
| `PointLayer`（`viewer.addPoints`）、`PointLayerOptions`、`ClusterOptions`、`MARKER_STYLES` | 点位图层：数据、样式规则、聚合 | 稳定 |
| `createCard`、`CardOptions` | 内置顶牌样式模板（自己拼顶牌时用） | 高级 |
| `parsePoints`、`resolvePointStyle`、`matchesRule`、`fillTemplate`、`pointsBBox`、`defaultTitle` | 点位解析与规则（纯函数，`PointLayer` 内部用的同一套） | 高级 |

格式与规则见 [markers.md](agents/markers.md)。

### 3.7 室内 / BIM

| 导出 | 用途 | 级别 |
| --- | --- | --- |
| `IndoorManager`（`viewer.indoor`） | `add(doc, baseUrl?)`、`remove`、`enter(entity)`、`back()`、`query(selector)`、`getById`、`events`（`beforeEnterLevel` / `enterLevel` / `leaveLevel`）、`registerLevelControl`；模型按需加载 `lazyModels`（默认 true）、预算 `modelBytesTarget` / `modelUnloadDelayMs`（按显存档位给）、读数 `modelBytes`，见 [indoor-bim.md](agents/indoor-bim.md) §5.4；选中 / 悬停的描边样式 `selectOutline` / `hoverOutline`（§1.9） | 稳定 |
| `Building`、`BuildingOptions`、`BimEntity`、`EntitySet` | 建筑（`modelsLoaded(entity)`：加载并等待该实体用到的模型，可用来预加载楼层；`modelBytes`）、实体（`setStyle`、`effects` / `setEffects`（§1.9）、`visible`、`levelOpacity`、`refreshTransform`）、查询结果的批量操作（`setStyle`、`setEffects`、`visible`） | 稳定 |
| `parseBuildingDoc`、`BuildingDoc`、`FloorDef`、`RoomDef`、`ThingDef`、`StructureDef` 等 | `three-geo-building` 文档格式与校验；[building-data-manual.md](building-data-manual.md) | 稳定 |
| `compileSelector`、`SelectorError`、`matchesSelector`、`closestMatching` | 选择器 | 稳定 |
| `LevelControl`、`BUILTIN_LEVEL_CONTROLS`、`buildingLevelControl` 等 | 层级的显隐、半透明、取景策略，可替换 | 稳定 |
| `LevelBindings`（`viewer.indoor.bindings`）、`LevelBinding`、`LevelBindingOptions`、`LevelBindingHooks`、`LevelShow`、`LevelShowState`、`LevelRelation`、`LEVEL_SHOW_MODES`、`levelRelation` / `levelShown` / `defaultLevelShow` | 层级绑定：图层等内容挂到层级节点，按所在层级显隐，实体模型可让位（`bind(content, options, hooks)`、`unbind`、`get`、`of(entity)`、`all`）。图层用自己的 `level` 选项；`bind` 给宿主自己的对象用（§1.14"层级绑定"、[indoor-bim.md](agents/indoor-bim.md) §6.5）。`LevelTree` 是高级 | 稳定 |
| `SplatRef` | 建筑文档里元素的 `splats` 项（绑定在该元素上的高斯泼溅场景） | 稳定 |
| `ContributionCuller`（`viewer.indoor.culling`）、`ContributionCullingOptions`、`DEFAULT_CULLING` | 贡献剔除，默认关闭：`enabled`、`configure`、`options`、`stats`、`invalidate` | 稳定 |
| `FloorOcclusion`（`viewer.indoor.ambientOcclusion`）、`FloorOcclusionOptions`、`FLOOR_OCCLUSION_DEFAULTS`、`BakedOcclusion`、`OcclusionGrid` | 楼层环境光遮蔽，默认开：`enabled`、`configure`、`options`、`bakedFloors`、`bytes`、`bakedFor`（§1.10）。`Building.contentVersion(floor)`：楼层上内容的版本号，变了就重新烘焙 | 稳定 |

格式、层级事件和选择器语法见 [indoor-bim.md](agents/indoor-bim.md)。

### 3.8 大气与 core

| 导出 | 级别 |
| --- | --- |
| `atmosphereUniforms`、`aerialScatteringAlong`、`ScatteringResult`、`shIrradiance`（§1.16 扩展接口；云移到了 `terra-viewer/weather`，§3.11） | 高级 |
| 雾与天空遮盖（§1.13）：`AtmosphereFog`（`viewer.fog`）、`FogOptions`、`FOG_DEFAULTS`、`fogAlong`、`mediumUniforms`、`extinctionForVisibility`、`visibilityForExtinction`；`viewer.skyCover` | 高级 |
| `Ellipsoid`、`cartographic`、`WGS84_A` / `WGS84_B`、`geodeticToEcef`、`geodeticNormal`、`sunDirectionECEF` | 稳定 |
| `EventEmitter`；`DEG2RAD`、`RAD2DEG`、`clamp`、`formatDegrees`、`formatDistance` | 稳定 |
| `GpuTier`、`GpuProfile`（含 `shadows`、`orderIndependentTransparency`、`clouds`、`weather`）、`TilesQuality`、`IndoorQuality`、`CloudQuality`、`WeatherQuality`（`viewer.gpu`、`GeoViewerOptions.gpuTier` 的类型） | 稳定 |
| `gpuProfile`、`classifyGpu`、`parseGpuTier`、`GPU_TIERS`、`GpuHints` | 高级 |
| 语言与错误（§1.6）：`LocaleId`、`DEFAULT_LOCALE`、`MESSAGES`、`ViewerMessages`、`ViewerMessageOverrides`、`resolveMessages`、`LocalizedText`、`localize`；`TerraViewError`、`TerraViewErrorCode`、`TerraViewErrorDetails`、`isTerraViewError` | 稳定 |

### 3.9 内部（不再导出）

2026-11-13 从入口移除（CHANGELOG）：`FrameCrossfade`（2026-11-18 起由 `LevelTransition` 取代，类型经 `viewer.levelTransition` 可见）、`decodeImage`、`isQuantizedMesh`、`WebMercatorTilingScheme` / `MERCATOR_MAX_LATITUDE` / `GeoRect`、`greenwichMeanSiderealTime`、`geoidUndulation`（EGM96 网格只在瓦片 Worker 里用，不再进主入口）、聚合树（`buildClusterTree` / `clusterLeaves` / `ClusterSelector` / `ClusterTree*` / `ClusterView`）、`createClusterCard` / `setClusterCount`。

公开对象上的内部成员（不在类型声明里）：`viewer` 的 `stars`、`sunLight`、`skyLight`、`skyProbe`、`labels`、`vectors`、`markerOcclusion`、`backdrop`、`pickReferenceSurface`；`viewer.globe` 的 `group`、`scheme`、`surfaceSignature`、`setOverlaySource`、`update`、`releaseHidden`、`sampleHeight`、`raycast`、`dispose`；`viewer.indoor.culling` 的 `update`、`forget`；`viewer.indoor.ambientOcclusion` 的 `update`、`pending`、`forget`、`dispose`；`viewer.shadows` 的 `update`、`bind`、`render`；`viewer.postProcessing` 的 `oitEnabled`、`oitSupported`、`oitTest`；`weatherKit(viewer).clouds` 的 `onChange`、`densityNode`、`densityVersion`、`volumetricOptions`、`weatherState`；`Building` 的 `updateModels`、`unloadableModels`、`unloadFloorModel`、`floorContentChanged`、`shadowBounds`，`BimEntity` 的 `releaseMeshes`、`highlight`、`resolvedEffects`、`collectDrawables`、`onEffects`；`viewer.indoor.markedEntities`；`Tiles3DLayer` 的 `highlighted`、`setHighlight`（用 `viewer.highlightTileFeature`）；`Marker` 的放置与测量方法。

### 3.10 子路径 `terra-viewer/effects`

| 导出 | 用途 | 级别 |
| --- | --- | --- |
| `effectKit`、`EffectKit` | 取得（第一次时创建）viewer 的特效包；扫描、围墙、飞线、流光、泛光、风格滤镜、时钟与帧率（§1.16） | 稳定 |
| `ScanLayer`、`ScanOptions`、`ScanType`、`SCAN_TYPES` | 扫描（扩散圈、雷达、扫描线、高度扫描） | 稳定 |
| `WallLayer`、`WallOptions`、`WallPattern`、`WALL_PATTERNS` | 围墙 / 电子围栏 | 稳定 |
| `FlyLineLayer`、`FlyLinesOptions`、`FlyLine`、`FlowLineLayer`、`FlowLinesOptions`、`FlowLine` | 飞线、流光 | 稳定 |
| `SceneBloom`、`BloomSettings`、`ColorLut`、`LutSettings`、`LutPreset`、`LUT_PRESETS`、`LUT_SIZE`、`lutPresetData` | 全局泛光、风格滤镜与预设表 | 稳定 |
| `EffectLayer`、`EffectLayerOptions`、`EffectLayerEvents`、`EffectLayerKind`、`AnyEffectLayer`、`GeoPoint` | 图层基类与共用类型 | 稳定 |

### 3.11 子路径 `terra-viewer/weather`

| 导出 | 用途 | 级别 |
| --- | --- | --- |
| `weatherKit`、`WeatherKit`、`WeatherTransition`、`WeatherEvents`、`DEFAULT_WEATHER_FRAME_RATE` | 取得（第一次时创建）viewer 的天气包：天气状态、过渡、事件、时钟与帧率（§1.13） | 稳定 |
| `WeatherOptions`、`ResolvedWeather`、`WeatherPreset`、`WEATHER_PRESETS`、`weatherPreset`、`isWeatherPreset`、`PrecipitationType`、`WeatherWind`、`FOG_FADE_HEIGHTS` | 天气的字段、预设与它们的值、雾随相机高度淡出的范围 | 稳定 |
| `CloudLayer`（`weatherKit(viewer).clouds`）、`CloudOptions`、`CLOUD_DEFAULTS`、`ResolvedCloudOptions`；体积云的 `VolumetricCloudOptions`、`VOLUMETRIC_CLOUD_DEFAULTS` | 云壳与体积云（0.3.0 之前在主入口） | 稳定 |

## 4. 多个 viewer

同一页面可以创建多个 `GeoViewer`（各自的容器、相机、图层、事件），可以混用 WebGPU 和 WebGL 后端（`forceWebGL`）。

模块级的共享状态（2026-11-12 逐项核对）：

| 共享的东西 | 位置 | 为什么安全 |
| --- | --- | --- |
| 瓦片持久缓存的数据库 | IndexedDB（`globe/tileStore`），按 `persistentCache.name` | 有意共享：同名的 viewer 和同源页面共用一份缓存和一个上限；每个 viewer 的主线程和每个瓦片 Worker 各开一条连接，写入在事务里串行，总量统计不会错 |
| 按域名的请求队列 | `globe/imagery/RequestScheduler` | 有意共享：浏览器的连接数本来就按页面算。影像在主线程直接取名额，地形 Worker 经主线程代领（`globe/requestSlots`），所以同一域名的影像、地形、所有 Worker 和所有 viewer 共用一个上限；viewer 销毁时它的 Worker 持有和排队的名额一并归还 |
| 瓦片着色器的节点图、占位纹理、形变位置节点 | `globe/TileMaterial` | 节点和纹理对象由每个渲染器各自编译、上传；从不释放，不会被某个 viewer 的 `dispose()` 带走 |
| `tileDebugUniforms` | `globe/TileMaterial` | 调试开关，有意让所有 viewer 一起变 |
| 大气 uniform（太阳方向、相机位置与高度、光照 / 大气开关） | `atmosphere/AtmosphereNodes` | 每个 viewer 渲染前重写全部值（帧内在 `updateEnvironment` 里；帧外的截图和层级切换截帧也先重写，见下） |
| 注记的相机 uniform 与节点 | `vector/LabelManager` | 同上，渲染前 `syncCamera` |
| 3D Tiles 渐显遮罩节点 | `tiles3d/nodeMaterials` | 只读节点图，逐材质参数走 `materialReference` |
| 空气透视的 `outputNode` | `atmosphere/AtmosphereNodes`（`aerialPerspectiveOutputNode`） | 只读节点图，读的是上面的大气 uniform（渲染前按 viewer 重写） |
| 楼层 AO 的 `colorNode` | `indoor/FloorOcclusion` | 只读节点图；贴图、范围、强度是材质属性，楼层坐标是逐对象 uniform（取自网格的 `userData`），都不跨 viewer |
| 日照阴影的接收节点（`sunShadowFactor`、无光照材质的 `unlitShadowOutputNode`）和它的 uniform：阴影图纹理、阴影矩阵、太阳方向、强度、纹素、柔化 | `lighting/SunShadows` | 每个 viewer 渲染前用 `shadows.bind()` 重写全部值（在 `updateEnvironment` 里，帧外渲染也先调用）；阴影图是各 viewer 自己的渲染目标，没有阴影时绑定自己的 1×1 空图。逐对象的阴影坐标矩阵在绘制时用当前值现算 |
| 太阳遮挡图的接收节点（`sunOcclusionFactor`，乘在 `sunShadowFactor` 里，云影用它）和它的 uniform：遮挡图纹理、世界到遮挡图的矩阵、强度、层的高度 | `lighting/sunOcclusion` | 每个 viewer 渲染前在 `shadows.bind()` 里绑定自己的 `shadows.occlusion`（帧内、帧外渲染都经它）；没有遮挡图或强度为 0 时接收方什么都不取样。逐对象矩阵在绘制时用当前值现算 |
| 体积云的噪声体（64³ RGBA8 数据）和生成它的 Worker | `weather/VolumetricClouds`（`terra-viewer/weather`） | 只读数据，整页生成一次；每个 viewer 各自建纹理上传。Worker 生成完立即关闭；还在生成时最后一个使用者销毁，Worker 随之关闭 |
| 局部场景的裁剪遮罩节点、瓦片裁剪基础材质 `GlobeTileClipped`、3D Tiles 的遮罩组合节点 | `region/regionMask`、`globe/TileMaterial`、`tiles3d/nodeMaterials` | 区域参数按渲染器存（`setRegionGpuState`，WeakMap），节点在每次渲染 / 每次绘制时读当前渲染器的状态，没开局部场景的 viewer 遮罩恒为真；不需要渲染前重写。地球瓦片只有跨区域边界时才用裁剪材质，别的 viewer 的瓦片不受影响 |
| 设备的几何与材质池 | `indoor/StylePool`（`sharedStylePool`） | 按键共享、引用计数：最后一个使用者释放后才 `dispose` |
| 选择器编译缓存 | `indoor/selector` | 纯函数结果 |
| 点位聚合 Worker | `markers/PointLayer` | 引用计数，最后一个点位图层销毁时关闭 |
| Zstandard 解码器（SPZ 4 的高斯泼溅文件） | `splats/SplatLayer` | 无状态的 WebAssembly 模块，首次用到时从 three.js 的 addon 加载，所有图层共用 |
| 泼溅射线查询的暂存数组 | `splats/splatIndex` | 一次查询内同步用完，不跨调用保留结果 |
| EGM96 网格 | `core/Geoid` | 只读数据，首次使用时解码；只在瓦片 Worker 里用（每个 Worker 一份） |
| 雾与天空遮盖的 uniform（`mediumUniforms`：开关、消光、参考高度与标高、相机高度与竖直方向、雾的环境光与太阳散射、相函数、起伏噪声的原点与轴、天空遮盖）和读它们的节点（`fogAlong`、地球瓦片、空气透视、天空） | `atmosphere/medium` | 每个 viewer 渲染前在 `updateEnvironment` 里重写全部值（`bindMedium`，帧外渲染也先经它）；没有雾的 viewer 写入"关"，节点里只多一个统一分支 |
| 天气包（`terra-viewer/weather`） | `weather/WeatherKit` 的 `WeakMap` | 按 viewer 持有：天气状态与过渡、云壳网格与材质、体积云的渲染目标与 uniform、云影的遮挡图、雨雪的粒子网格、渲染目标与 uniform 都属于一个 viewer 的天气包，随它释放；模块级的只有上一行的噪声体。雾和天空遮盖写的是该 viewer 自己的 `viewer.fog` / `viewer.skyCover` |
| 特效包（`terra-viewer/effects`） | `effects/EffectKit` 的 `WeakMap` | 按 viewer 持有：扫描 pass、泛光、滤镜、每个图层的材质和 uniform 都属于一个 viewer 的特效包，随它释放。模块级的只有图层编号计数和 `regionMaskNode`（见上一行） |

实测（2026-11-12，Chrome，演示应用的 WebGPU viewer 旁边再建 viewer）：一个 WebGL viewer 与演示应用的 WebGPU viewer 同时加载同一栋建筑（共用样式池的材质），然后销毁；再轮流以 WebGPU / WebGL 创建 6 个 viewer，各加建筑和 300 个聚合点位、渲染后销毁。全程控制台无错误，演示应用的建筑照常渲染（材质没有被别的 viewer 的销毁释放），最后只剩一个 canvas。另外，反复创建、销毁 40 次的泄漏测试见路线图 §10.5：Worker、canvas、`tv-*` 节点、窗口 / 文档监听、rAF 都回到基线。

**新增模块级状态时**：先想清楚它该按 viewer 持有还是全局共享（AGENTS.md §3.10）；共享的写进上表。存放"当前相机""当前开关"这类按 viewer 不同的值的共享 uniform，必须在该 viewer 的每次渲染前重写，包括帧循环之外的渲染。

## 5. 还没有的东西

- 发布在 npm 上（`terra-viewer`），0.2.0 起的 tgz 也随 GitHub Release 提供。许可证 Apache-2.0，见仓库根目录的 `LICENSE`。包名 `terra-viewer`（2026-11-25 由 `terra-view` 改来：npm 上已有 `terraview`，npm 不允许新建的无 scope 包名去掉 `.` `-` `_` 后与已有包相同，`terra-view` 会撞上；`terra-viewer` 去掉连字符后是 `terraviewer`，没有人注册）。
- 显示文案只内置 `zh-CN` 和 `en` 两种语言（§1.6）；其他语言用 `messages` 逐项改写。
- 没有 CommonJS / UMD 产物，只有 ES 模块。
- 示例数据（`demo/data/`）和演示面板（`demo/ui/`）不随包发布。
