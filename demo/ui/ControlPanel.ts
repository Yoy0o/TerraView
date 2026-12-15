import { Vector3 } from 'three';
import {
  AWS_TERRARIUM,
  cesiumIonTerrain,
  COLOR_GRADING_PRESETS,
  DEG2RAD,
  findImageryPreset,
  type GeoViewer,
  IMAGERY_PRESETS,
  type ImageryProvider,
  localize,
  lookAtHeadingPitchRange,
  mapboxTerrain,
  maptilerTerrain,
  quantizedMeshFromLayerJson,
  type TerrainSource,
  tileDebugUniforms,
  type Tiles3DLayer,
  type TilesetSource,
  XYZImageryProvider,
} from 'terra-viewer';
import { weatherKit, type WeatherOptions, type WeatherPreset } from 'terra-viewer/weather';
import { h, section, slider, toggle } from './dom';
import { describeError } from './errors';
import { autoRotateLabel } from './NavigationBar';
import { IndoorPanel } from './IndoorPanel';
import { LocalScenePanel } from './LocalScenePanel';
import { BOOKMARKS, TILESET_PRESETS, type Bookmark } from './presets';
import { OverlayPanel } from './OverlayPanel';
import { PointPanel } from './PointPanel';
import { SplatPanel } from './SplatPanel';
import { saveSettings, type Settings, type TerrainChoice } from './settings';
import { VectorPanel } from './VectorPanel';

/** Builds an imagery provider from saved settings (shared with startup). */
export function createImagery(settings: Settings): ImageryProvider {
  if (settings.imagery === 'custom' && settings.customImageryUrl) {
    return new XYZImageryProvider({ id: 'custom', name: '自定义', url: settings.customImageryUrl, subdomains: ['a', 'b', 'c'], maxZoom: 20 });
  }
  const preset = findImageryPreset(settings.imagery) ?? IMAGERY_PRESETS[0];
  if (preset.requiresKey === 'tianditu' && !settings.tiandituKey) return IMAGERY_PRESETS[0].create();
  return preset.create(settings.tiandituKey);
}

/** Resolves the saved terrain choice (some sources need network calls, e.g. Cesium ion). */
export async function createTerrain(s: Settings): Promise<TerrainSource | null> {
  switch (s.terrainSource) {
    case 'none':
      return null;
    case 'aws':
      return AWS_TERRARIUM;
    case 'mapbox':
      if (!s.mapboxToken) throw new Error('请填写 Mapbox access token');
      return mapboxTerrain(s.mapboxToken);
    case 'maptiler':
      if (!s.maptilerKey) throw new Error('请填写 MapTiler key');
      return maptilerTerrain(s.maptilerKey);
    case 'cesium':
      if (!s.ionToken) throw new Error('请填写 Cesium ion token');
      return cesiumIonTerrain(s.ionToken, 1);
    case 'qm-url':
      if (!s.quantizedMeshUrl) throw new Error('请填写 quantized-mesh 地址');
      return quantizedMeshFromLayerJson(s.quantizedMeshUrl, { name: '自定义 quantized-mesh' });
  }
}

const TERRAIN_CHOICES: { id: TerrainChoice; name: string }[] = [
  { id: 'none', name: '无地形（椭球面）' },
  { id: 'aws', name: 'AWS Terrain Tiles（免 key）' },
  { id: 'mapbox', name: 'Mapbox Terrain-RGB（需 token）' },
  { id: 'maptiler', name: 'MapTiler Terrain（需 key）' },
  { id: 'cesium', name: 'Cesium World Terrain（需 ion token）' },
  { id: 'qm-url', name: '自定义 quantized-mesh（layer.json）' },
];

export class ControlPanel {
  readonly root: HTMLElement;
  readonly vectorPanel: VectorPanel;
  readonly pointPanel: PointPanel;
  readonly splatPanel: SplatPanel;
  readonly indoorPanel: IndoorPanel;
  /** Local scene (sandbox) of the globe scene, separate from the building levels. */
  readonly localPanel: LocalScenePanel;
  private readonly layerList = h('div', { class: 'layer-list' });
  private readonly message = h('div', { class: 'panel-message', role: 'status' });

  constructor(
    private readonly viewer: GeoViewer,
    private readonly settings: Settings,
  ) {
    const collapse = h('button', { class: 'panel-toggle', title: '收起 / 展开面板', 'aria-label': '收起或展开面板' }, '☰');
    this.vectorPanel = new VectorPanel(viewer, (text, kind) => this.notify(text, kind));
    this.pointPanel = new PointPanel(viewer, (text, kind) => this.notify(text, kind));
    this.splatPanel = new SplatPanel(viewer, (text, kind) => this.notify(text, kind));
    this.indoorPanel = new IndoorPanel(viewer, (text, kind) => this.notify(text, kind));
    this.localPanel = new LocalScenePanel(viewer, (text, kind) => this.notify(text, kind));
    const body = h(
      'div',
      { class: 'panel-body' },
      this.basemapSection(),
      this.terrainSection(),
      this.cacheSection(),
      this.vectorPanel.root,
      this.pointPanel.root,
      this.indoorPanel.root,
      this.sceneSection(),
      this.localPanel.root,
      this.tilesSection(),
      this.splatPanel.root,
      this.cameraSection(),
      this.bookmarkSection(),
      this.debugSection(),
    );
    this.root = h('aside', { class: 'panel' }, h('header', { class: 'panel-header' }, h('span', {}, '图层与场景'), collapse), this.message, body);
    collapse.addEventListener('click', () => this.root.classList.toggle('collapsed'));
    if (window.matchMedia('(max-width: 640px)').matches) this.root.classList.add('collapsed');
    viewer.events.on('tilesets-changed', () => this.renderLayers());
    // Globe failures through the viewer's 'error' event; layer failures are reported where each layer is added.
    viewer.events.on('error', ({ source, error }) => {
      if (source === 'imagery') this.notify(`${describeError(error)}，可在“底图影像”里切换其他服务。`, 'error');
      else if (source === 'terrain') this.notify(`${describeError(error)}，可在面板里换一个地形源或关闭地形。`, 'error');
    });
  }

  private save(): void {
    saveSettings(this.settings);
  }

  /** Shows a message at the top of the panel (errors stay longer). */
  notify(text: string, kind: 'info' | 'error' = 'info'): void {
    this.message.textContent = text;
    this.message.className = `panel-message visible ${kind}`;
    window.clearTimeout((this.message as unknown as { timer?: number }).timer);
    const ms = kind === 'error' ? 15000 : 6000;
    (this.message as unknown as { timer?: number }).timer = window.setTimeout(() => this.message.classList.remove('visible'), ms);
  }

  // ---------------------------------------------------------------------------

  private basemapSection(): HTMLElement {
    const s = this.settings;
    const select = h('select', { 'aria-label': '底图' });
    for (const p of IMAGERY_PRESETS) select.append(h('option', { value: p.id }, localize(p.label)));
    select.append(h('option', { value: 'custom' }, '自定义 XYZ URL'));
    select.value = s.imagery;

    const keyInput = h('input', { type: 'password', placeholder: '天地图 tk（浏览器端 key）', value: s.tiandituKey, autocomplete: 'off' });
    keyInput.addEventListener('change', () => {
      s.tiandituKey = keyInput.value.trim();
      this.save();
    });
    const urlInput = h('input', { type: 'url', placeholder: 'https://{s}.example.com/{z}/{x}/{y}.png', value: s.customImageryUrl });
    const urlRow = h('div', { class: 'row' }, urlInput);
    const apply = h('button', { class: 'btn' }, '应用');
    const keys = h('details', { class: 'keys' }, h('summary', {}, '访问凭证：天地图 key（仅存本机）'), keyInput);
    const extra = h('div', { class: 'stack' }, urlRow, apply);

    const refresh = () => {
      urlRow.hidden = select.value !== 'custom';
      apply.hidden = urlRow.hidden && select.value !== 'tianditu-img';
      if (select.value === 'tianditu-img') keys.open = true;
    };
    const commit = () => {
      s.imagery = select.value;
      s.tiandituKey = keyInput.value.trim();
      s.customImageryUrl = urlInput.value.trim();
      if (s.imagery === 'tianditu-img' && !s.tiandituKey) return this.notify('请先填写天地图 key', 'error');
      if (s.imagery === 'custom' && !s.customImageryUrl) return this.notify('请先填写 XYZ 模板 URL', 'error');
      this.save();
      this.viewer.globe.setImagery(createImagery(s));
    };
    select.addEventListener('change', () => {
      refresh();
      if (apply.hidden) commit();
    });
    apply.addEventListener('click', commit);
    refresh();
    const overlays = new OverlayPanel(this.viewer, s, () => this.save(), (t, k) => this.notify(t, k));
    return section('底图影像', select, extra, keys, overlays.root);
  }

  private terrainSection(): HTMLElement {
    const s = this.settings;
    const select = h('select', { 'aria-label': '地形源' }, ...TERRAIN_CHOICES.map((c) => h('option', { value: c.id }, c.name)));
    select.value = s.terrainSource;
    const token = h('input', { type: 'password', autocomplete: 'off' });
    const url = h('input', { type: 'url', placeholder: 'https://…/layer.json（或其所在目录）', value: s.quantizedMeshUrl });
    const tokenRow = h('div', { class: 'row' }, token);
    const urlRow = h('div', { class: 'row' }, url);
    const apply = h('button', { class: 'btn' }, '应用');
    const hint = h('p', { class: 'hint' });

    const refresh = () => {
      const c = select.value as TerrainChoice;
      tokenRow.hidden = !['mapbox', 'maptiler', 'cesium'].includes(c);
      urlRow.hidden = c !== 'qm-url';
      apply.hidden = tokenRow.hidden && urlRow.hidden;
      token.placeholder = c === 'mapbox' ? 'Mapbox access token' : c === 'maptiler' ? 'MapTiler key' : 'Cesium ion access token';
      token.value = c === 'mapbox' ? s.mapboxToken : c === 'maptiler' ? s.maptilerKey : c === 'cesium' ? s.ionToken : '';
      hint.textContent =
        c === 'cesium' || c === 'qm-url'
          ? 'quantized-mesh 地形为椭球高，按地理瓦片在 Worker 中重采样到墨卡托网格。'
          : c === 'none'
            ? '关闭地形时地表为 WGS84 椭球面。'
            : '海拔经 EGM96 大地水准面改正为椭球高，可与 3D Tiles 对齐；海面按平均海平面处理。';
    };
    const commit = () => {
      const c = select.value as TerrainChoice;
      if (c === 'mapbox') s.mapboxToken = token.value.trim();
      if (c === 'maptiler') s.maptilerKey = token.value.trim();
      if (c === 'cesium') s.ionToken = token.value.trim();
      if (c === 'qm-url') s.quantizedMeshUrl = url.value.trim();
      s.terrainSource = c;
      s.terrain = c !== 'none';
      this.save();
      void this.applyTerrain();
    };
    select.addEventListener('change', () => {
      refresh();
      if (apply.hidden) commit();
    });
    apply.addEventListener('click', commit);
    refresh();

    const exag = slider('高程夸张', { min: 1, max: 5, step: 0.5, value: s.exaggeration, format: (v) => `${v.toFixed(1)}×` }, (v) => {
      s.exaggeration = v;
      this.save();
      const current = this.viewer.globe.terrainSource;
      if (current) this.viewer.globe.setTerrain(current, v);
    });
    return section('地形', select, tokenRow, urlRow, apply, exag.root, hint);
  }

  /** Persistent tile cache (viewer.globe.persistentCache): on / off, usage, clearing. */
  private cacheSection(): HTMLElement {
    const s = this.settings;
    const globe = this.viewer.globe;
    const info = h('p', { class: 'hint' });
    const refresh = async () => {
      const cache = globe.persistentCache;
      if (!cache) {
        info.textContent = '关闭时只靠浏览器自己的 HTTP 缓存（多数服务约一天）。开启后影像、叠加图层和地形保存在本机 IndexedDB，第二天或断网时不必重新下载。';
        return;
      }
      const { bytes, count } = await cache.usage();
      info.textContent = `已保存 ${count} 块瓦片，${(bytes / 1048576).toFixed(1)} MB（上限 ${Math.round(cache.options.maxBytes / 1048576)} MB）；本页影像命中 ${cache.hits}、未命中 ${cache.misses}。`;
    };
    const update = h('button', { class: 'btn' }, '刷新');
    const clear = h('button', { class: 'btn' }, '清空');
    const buttons = h('div', { class: 'row' }, update, clear);
    update.addEventListener('click', () => void refresh());
    clear.addEventListener('click', async () => {
      await globe.persistentCache?.clear();
      this.notify('瓦片缓存已清空');
      void refresh();
    });
    const on = toggle('保存下载过的瓦片（本机）', s.tileCache, (v) => {
      s.tileCache = v;
      this.save();
      globe.setPersistentCache(v);
      buttons.hidden = !v;
      void refresh();
    });
    buttons.hidden = !s.tileCache;
    void refresh();
    return section('瓦片缓存', on, buttons, info);
  }

  /** Applies the saved terrain choice, reporting errors in the panel. */
  async applyTerrain(): Promise<void> {
    try {
      const source = await createTerrain(this.settings);
      this.viewer.globe.setTerrain(source, this.settings.exaggeration);
      if (source && source !== AWS_TERRARIUM) this.notify(`地形：${source.name}`);
    } catch (err) {
      this.notify(`地形加载失败：${describeError(err)}`, 'error');
    }
  }

  private sceneSection(): HTMLElement {
    const s = this.settings;
    const v = this.viewer;
    const hours = (d: Date) => d.getHours() + d.getMinutes() / 60;
    const time = slider('本地时间', { min: 0, max: 24, step: 0.25, value: hours(v.date), format: formatHour }, (val) => {
      const d = new Date(v.date);
      d.setHours(Math.floor(val), Math.round((val % 1) * 60), 0, 0);
      v.date = d;
    });
    const play = toggle('时间流逝（1 小时/秒）', false, (on) => {
      v.timeMultiplier = on ? 3600 : 0;
    });
    const now = h('button', { class: 'btn ghost' }, '现在');
    now.addEventListener('click', () => {
      v.date = new Date();
      time.setValue(hours(v.date));
    });
    v.events.on('frame', () => {
      if (v.timeMultiplier !== 0) time.setValue(hours(v.date));
    });

    return section(
      '场景',
      toggle('大气散射', s.atmosphere, (on) => {
        s.atmosphere = on;
        v.atmosphere = on;
        this.save();
      }),
      toggle('太阳光照 / 昼夜', s.lighting, (on) => {
        s.lighting = on;
        v.lighting = on;
        this.save();
      }),
      toggle('星空', s.stars, (on) => {
        s.stars = on;
        v.showStars = on;
        this.save();
      }),
      toggle(
        '日照阴影',
        v.shadows.enabled,
        (on) => {
          v.shadows.enabled = on;
        },
        '开启太阳光照时，建筑和设备在自身、地面和 3D Tiles 上投下阴影（?shadows=0|1）',
      ),
      toggle(
        '透明顺序无关混合（OIT）',
        v.transparency.orderIndependent,
        (on) => {
          v.transparency.orderIndependent = on;
        },
        v.transparency.supported
          ? '玻璃幕墙、半透明房间按权重混合，从任何角度看都不会因排序跳变；多占两张画布大小的缓冲（?oit=0|1）'
          : 'WebGL 后端不支持，透明物体仍按距离排序',
      ),
      toggle(
        '静止超采样',
        v.supersampling.enabled,
        (on) => {
          s.supersampling = on;
          v.supersampling.enabled = on;
          this.save();
        },
        '画面静止 1 秒后用多帧亚像素抖动平均出抗锯齿画面，然后停止重画，直到画面有变化',
      ),
      toggle(
        '鲜明调色',
        s.grading === 'vivid',
        (on) => {
          s.grading = on ? 'vivid' : 'neutral';
          v.colorGrading.set(COLOR_GRADING_PRESETS[s.grading]);
          this.save();
        },
        '对比度 ×1.05、饱和度 ×1.1',
      ),
      time.root,
      h('div', { class: 'row' }, play, now),
      ...this.weatherControls(),
      ...this.cloudControls(),
      ...this.introControls(),
    );
  }

  /** Cloud layer: on / off, coverage, drift speed (state read from the viewer, which URL parameters may have set). */
  private cloudControls(): HTMLElement[] {
    const s = this.settings;
    const clouds = weatherKit(this.viewer).clouds;
    const o = clouds.getOptions();
    const coverage = slider('云量', { min: 0, max: 1, step: 0.05, value: o.coverage, format: (x) => `${Math.round(x * 100)}%` }, (x) => {
      s.cloudCoverage = x;
      clouds.set({ coverage: x });
      this.save();
    });
    const speed = slider('云层飘动', { min: 0, max: 3, step: 0.1, value: Math.abs(o.speed), format: (x) => `${x.toFixed(1)}°/s` }, (x) => {
      s.cloudSpeed = x;
      clouds.set({ speed: x });
      this.save();
    });
    // Volumetric clouds near the ground (they share the layer's switch and coverage).
    const v = o.volumetric;
    const base = slider('云底高度', { min: 300, max: 6000, step: 100, value: v.bottom, format: (x) => `${Math.round(x)} m` }, (x) => {
      s.cloudBase = x;
      clouds.set({ volumetric: { bottom: x } });
      this.save();
    });
    const wind = slider('风速', { min: 0, max: 30, step: 1, value: v.windSpeed, format: (x) => `${Math.round(x)} m/s` }, (x) => {
      s.cloudWind = x;
      clouds.set({ volumetric: { windSpeed: x } });
      this.save();
    });
    const volumetricDetail = h('div', { class: 'stack' }, base.root, wind.root);
    volumetricDetail.hidden = !v.enabled;
    const volumetric = toggle(
      '体积云（近地）',
      v.enabled,
      (on) => {
        s.cloudVolumetric = on;
        clouds.set({ volumetric: { enabled: on } });
        volumetricDetail.hidden = !on;
        this.save();
      },
      '相机在约 300 km 以下时显示立体积云：可飞入云中、从云上俯瞰；开“太阳光照”时在地面、建筑和倾斜摄影上投下云影。风速为 0 时云静止，画面才能静止并做超采样',
    );
    const detail = h('div', { class: 'stack' }, coverage.root, speed.root, volumetric, volumetricDetail);
    detail.hidden = !clouds.visible;
    const show = toggle(
      '云层',
      clouds.visible,
      (on) => {
        s.clouds = on;
        clouds.visible = on;
        detail.hidden = !on;
        this.save();
      },
      '远看是覆盖全球的动态云层（约 500 km 以下淡出），近地是体积云（可在下方关闭）',
    );
    // The weather sets the clouds' visibility, coverage, base and wind: show where it left them.
    weatherKit(this.viewer).events.on('settled', () => {
      const now = clouds.getOptions();
      coverage.setValue(now.coverage);
      base.setValue(now.volumetric.bottom);
      wind.setValue(now.volumetric.windSpeed);
      (show.querySelector('input') as HTMLInputElement).checked = now.visible;
      detail.hidden = !now.visible;
    });
    return [show, detail];
  }

  /**
   * Weather (terra-viewer/weather): presets with a 4 s transition, then visibility, rain / snow and
   * wind over them. Not saved: `?weather=rain` sets it for a visit. After a preset the weather
   * owns the clouds' coverage and wind until the host changes them again.
   */
  private weatherControls(): HTMLElement[] {
    const weather = weatherKit(this.viewer);
    const names: [WeatherPreset, string][] = [
      ['clear', '晴'],
      ['cloudy', '多云'],
      ['overcast', '阴'],
      ['rain', '雨'],
      ['storm', '暴雨'],
      ['snow', '雪'],
      ['fog', '雾'],
      ['haze', '霾'],
    ];
    // Visibility on a log scale: 0 → 100 m … 0.9 → 50 km, the right end (1) → no fog.
    const toVisibility = (x: number) => (x >= 0.999 ? Infinity : 100 * Math.pow(500, x / 0.9));
    const fromVisibility = (v: number) => (Number.isFinite(v) ? Math.min(0.9, Math.max(0, (0.9 * Math.log(v / 100)) / Math.log(500))) : 1);
    const formatVisibility = (x: number) => {
      const v = toVisibility(x);
      return !Number.isFinite(v) ? '无雾' : v >= 1000 ? `${(v / 1000).toFixed(v >= 10_000 ? 0 : 1)} km` : `${Math.round(v)} m`;
    };
    const visibility = slider('能见度', { min: 0, max: 1, step: 0.01, value: 1, format: formatVisibility }, (x) => apply({ visibility: toVisibility(x) }));
    const precipitation = slider('降水', { min: 0, max: 1, step: 0.05, value: 0, format: (x) => (x === 0 ? '无' : `${Math.round(x * 100)}%`) }, (x) => apply({ precipitation: x }));
    const wind = slider('地面风', { min: 0, max: 20, step: 0.5, value: 0, format: (x) => `${x.toFixed(1)} m/s` }, (x) => apply({ wind: { speed: x } }));
    const snow = toggle('降雪', false, (on) => apply({ precipitationType: on ? 'snow' : 'rain' }), '雨换成雪（过渡时两种粒子交叉淡化）');
    const paused = toggle('暂停雨雪', weather.paused, (on) => (weather.paused = on), '雨雪停在当前位置，画面可以静止并做超采样；云按自己的风继续移动');
    const chips = names.map(([preset, label]) => {
      const b = h('button', { class: 'chip', title: preset }, label);
      b.addEventListener('click', () => apply({ preset }, 4));
      return b;
    });
    const detail = h('div', { class: 'stack' }, visibility.root, precipitation.root, wind.root, h('div', { class: 'row' }, snow, paused));
    const sync = () => {
      const w = weather.get();
      detail.hidden = w === null;
      chips.forEach((b, i) => b.classList.toggle('active', w?.preset === names[i][0]));
      if (!w) return;
      visibility.setValue(fromVisibility(w.visibility));
      precipitation.setValue(w.precipitation);
      wind.setValue(w.wind.speed);
      (snow.querySelector('input') as HTMLInputElement).checked = w.precipitationType === 'snow';
    };
    const apply = (options: WeatherOptions, duration = 0) => {
      weather.set(options, { duration });
      sync();
    };
    // Set by ?weather before the panel was built.
    weather.events.on('change', sync);
    sync();
    return [
      h('div', { class: 'subhead', title: '雾、阴天变暗、雨雪、云量和风由一个天气状态统一驱动（terra-viewer/weather），切换预设时 4 秒过渡' }, '天气'),
      h('div', { class: 'chips' }, ...chips),
      detail,
    ];
  }

  /** Opening spin: play on startup (saved), replay now. */
  private introControls(): HTMLElement[] {
    const s = this.settings;
    const nav = this.viewer.navigation;
    const replay = h('button', { class: 'btn ghost', title: '地球自转数秒后停在当前视角；任意操作即停止' }, '重播');
    replay.addEventListener('click', () => void nav.playIntro({ ...nav.introOptions, force: true }));
    const enabled = toggle(
      '开场动画',
      s.intro,
      (on) => {
        s.intro = on;
        this.save();
      },
      '打开页面时地球自转数秒后停在初始视角（URL 参数 ?intro=0 / 1 可临时关闭或开启）',
    );
    return [h('div', { class: 'row' }, enabled, replay)];
  }

  private tilesSection(): HTMLElement {
    const s = this.settings;
    const presetButtons = TILESET_PRESETS.map((p) => {
      const b = h('button', { class: 'chip', title: p.note ?? '' }, p.name);
      b.addEventListener('click', () => {
        if (p.kind === 'url' && p.url) this.loadTileset({ type: 'url', url: p.url }, p.name, { clampToTerrain: p.ellipsoidAligned });
        else if (p.kind === 'google') {
          if (!s.googleKey) return this.notify('请在下方填写 Google Map Tiles API Key', 'error');
          this.loadTileset({ type: 'google', apiKey: s.googleKey }, p.name, { hideGlobe: true });
        } else if (p.kind === 'ion' && p.assetId) {
          if (!s.ionToken) return this.notify('请在下方填写 Cesium ion token', 'error');
          this.loadTileset({ type: 'ion', assetId: p.assetId, token: s.ionToken }, p.name);
        }
      });
      return b;
    });

    const urlInput = h('input', { type: 'url', placeholder: 'https://…/tileset.json' });
    const loadUrl = h('button', { class: 'btn' }, '加载');
    loadUrl.addEventListener('click', () => {
      const url = urlInput.value.trim();
      if (!url) return this.notify('请填写 tileset.json 地址', 'error');
      this.loadTileset({ type: 'url', url });
    });

    const ionAsset = h('input', { type: 'number', placeholder: 'ion 资产 ID', min: 1 });
    const loadIon = h('button', { class: 'btn' }, '加载');
    loadIon.addEventListener('click', () => {
      const id = Number(ionAsset.value);
      if (!id) return this.notify('请填写 ion 资产 ID', 'error');
      if (!s.ionToken) return this.notify('请先填写 Cesium ion token', 'error');
      this.loadTileset({ type: 'ion', assetId: id, token: s.ionToken });
    });

    const keyField = (placeholder: string, value: string, onSave: (v: string) => void) => {
      const input = h('input', { type: 'password', placeholder, value, autocomplete: 'off' });
      input.addEventListener('change', () => {
        onSave(input.value.trim());
        this.save();
      });
      return input;
    };

    const details = h(
      'details',
      { class: 'keys' },
      h('summary', {}, '访问凭证（仅保存在本机浏览器）'),
      keyField('Cesium ion access token', s.ionToken, (v) => (s.ionToken = v)),
      keyField('Google Map Tiles API key', s.googleKey, (v) => (s.googleKey = v)),
    );

    this.renderLayers();
    return section(
      '3D Tiles',
      h('div', { class: 'chips' }, ...presetButtons),
      h('div', { class: 'row' }, urlInput, loadUrl),
      h('div', { class: 'row' }, ionAsset, loadIon),
      details,
      this.layerList,
    );
  }

  private loadTileset(source: TilesetSource, name?: string, opts: { hideGlobe?: boolean; clampToTerrain?: boolean } = {}): void {
    const layer = this.viewer.addTileset({ source, name, errorTarget: source.type === 'google' ? 20 : 12 });
    if (opts.hideGlobe) this.viewer.showGlobe = false;
    this.notify(`正在加载：${layer.name}`);
    layer.events.on('ready', ({ sphere }) => {
      this.notify(`已加载：${layer.name}`);
      // Global datasets (Google) cover the planet; only fly to local ones.
      if (sphere.radius < 2e6) {
        if (opts.clampToTerrain) this.clampToTerrain(layer);
        void this.viewer.flyToSphere(sphere).then(() => {
          // Finer terrain is loaded by now: refine the offset.
          if (opts.clampToTerrain) this.clampToTerrain(layer);
        });
      }
      this.renderLayers();
    });
    layer.events.on('error', ({ error }) => this.notify(`加载失败：${layer.name}：${describeError(error)}`, 'error'));
  }

  /** Lifts an ellipsoid-based tileset so its center sits on the current terrain. */
  private clampToTerrain(layer: Tiles3DLayer): void {
    const v = this.viewer;
    if (!v.globe.terrainSource || !layer.ready) return;
    const c = v.ellipsoid.cartesianToCartographic(layer.boundingSphere.center);
    if (!c) return;
    const ground = v.globe.getHeight(c.longitude, c.latitude);
    if (ground === null) return;
    layer.heightOffset = Math.round(ground);
    this.renderLayers();
  }

  private renderLayers(): void {
    const list = this.layerList;
    list.replaceChildren();
    const layers = this.viewer.tilesets;
    if (layers.length === 0) {
      list.append(h('p', { class: 'hint' }, '尚未加载 3D Tiles。'));
      return;
    }
    for (const layer of layers) list.append(this.layerRow(layer));
    if (!this.viewer.showGlobe) {
      const show = h('button', { class: 'btn ghost' }, '重新显示地球瓦片');
      show.addEventListener('click', () => {
        this.viewer.showGlobe = true;
        this.renderLayers();
      });
      list.append(show);
    }
  }

  private layerRow(layer: Tiles3DLayer): HTMLElement {
    const vis = h('input', { type: 'checkbox', title: '显示 / 隐藏' });
    vis.checked = layer.visible;
    vis.addEventListener('change', () => (layer.visible = vis.checked));
    const fly = h('button', { class: 'icon-btn', title: '飞到图层' }, '⌖');
    fly.addEventListener('click', () => {
      if (layer.ready && layer.boundingSphere.radius < 2e6) void this.viewer.flyToSphere(layer.boundingSphere);
    });
    const remove = h('button', { class: 'icon-btn', title: '移除' }, '✕');
    remove.addEventListener('click', () => {
      this.viewer.removeTileset(layer);
      if (this.viewer.tilesets.length === 0) this.viewer.showGlobe = true;
      this.renderLayers();
    });
    const offset = h('input', { type: 'number', step: 1, value: layer.heightOffset, title: '高度偏移 (m)', class: 'offset' });
    offset.addEventListener('change', () => (layer.heightOffset = Number(offset.value) || 0));
    const clamp = h('button', { class: 'icon-btn', title: '贴地：把图层中心抬到地形高度' }, '⤓');
    clamp.addEventListener('click', () => this.clampToTerrain(layer));
    return h('div', { class: 'layer-row' }, vis, h('span', { class: 'layer-name', title: layer.name }, layer.name), offset, clamp, fly, remove);
  }

  /** Camera controls (ThingJS "控制交互"): orbit pivot, pitch limit, inertia, auto orbit. */
  private cameraSection(): HTMLElement {
    const c = this.viewer.controller;
    const pivot = h(
      'select',
      { 'aria-label': '右键旋转中心' },
      h('option', { value: 'center' }, '右键绕屏幕中心旋转'),
      h('option', { value: 'cursor' }, '右键绕光标处旋转'),
    );
    pivot.value = c.orbitPivot;
    pivot.addEventListener('change', () => (c.orbitPivot = pivot.value as 'center' | 'cursor'));
    const maxTilt = slider(
      '最大倾斜',
      { min: 10, max: 88, step: 1, value: 90 + c.pitchRangeDeg[1], format: (v) => `${v.toFixed(0)}°` },
      (v) => (c.pitchRangeDeg = [c.pitchRangeDeg[0], -(90 - v)]),
    );
    const nav = this.viewer.navigation;
    const orbit = h('button', { class: 'btn ghost' }, '自动旋转');
    orbit.addEventListener('click', () => nav.toggleAutoRotate());
    // The behavior follows the view (globe spin / orbit / tilt then orbit): keep the label in step a few times per second.
    let frame = 0;
    const refresh = () => {
      const running = nav.isAutoRotating;
      const mode = running ? null : nav.autoRotateMode;
      orbit.disabled = mode === 'none';
      orbit.textContent = running ? '停止旋转' : mode === 'globe' ? '地球自转' : '环绕浏览';
      orbit.title = running ? '停止自动旋转' : autoRotateLabel(mode!);
    };
    this.viewer.events.on('frame', () => {
      if (++frame % 15 === 0) refresh();
    });
    refresh();
    return section(
      '相机',
      pivot,
      maxTilt.root,
      h('div', { class: 'row' }, toggle('惯性', c.inertia, (on) => (c.inertia = on)), orbit),
      h('p', { class: 'hint' }, '右键拖拽：水平调航向、垂直调俯仰；滚轮缩放保持当前航向与俯仰。'),
    );
  }

  private bookmarkSection(): HTMLElement {
    const buttons = BOOKMARKS.map((b) => {
      const btn = h('button', { class: 'chip' }, b.name);
      btn.addEventListener('click', () => this.flyToBookmark(b));
      return btn;
    });
    return section('视点', h('div', { class: 'chips' }, ...buttons));
  }

  private flyToBookmark(b: Bookmark): void {
    const v = this.viewer;
    const target = v.ellipsoid.cartographicToCartesian(b.target[0] * DEG2RAD, b.target[1] * DEG2RAD, b.target[2]);
    const position = new Vector3();
    lookAtHeadingPitchRange(v.ellipsoid, target, b.heading * DEG2RAD, b.pitch * DEG2RAD, b.range, position, v.camera.quaternion.clone());
    void v.controller.flyTo({ position, heading: b.heading * DEG2RAD, pitch: b.pitch * DEG2RAD });
  }

  private debugSection(): HTMLElement {
    const s = this.settings;
    const g = this.viewer.globe;
    const quality = slider(
      '影像精度 (SSE)',
      { min: 0.75, max: 3, step: 0.25, value: s.quality, format: (v) => `${v.toFixed(2)} px` },
      (v) => {
        s.quality = v;
        g.maxScreenSpaceError = v;
        this.save();
      },
    );
    g.maxScreenSpaceError = s.quality;
    const details = h(
      'details',
      { class: 'debug' },
      h('summary', {}, '调试'),
      quality.root,
      toggle('瓦片边界', false, (v) => (tileDebugUniforms.showTileBorders.value = v ? 1 : 0)),
      toggle('按层级着色', false, (v) => (tileDebugUniforms.levelTint.value = v ? 1 : 0)),
      toggle('线框', false, (v) => g.setWireframe(v)),
      toggle('冻结 LOD', false, (v) => (g.freeze = v)),
    );
    return h('section', { class: 'panel-section' }, details);
  }
}

function formatHour(v: number): string {
  const hh = Math.floor(v) % 24;
  const mm = Math.round((v % 1) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
