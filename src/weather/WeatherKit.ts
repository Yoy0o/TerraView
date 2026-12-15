/**
 * The weather kit of a viewer (`weatherKit(viewer)`, roadmap M4.10): the clouds for now (the
 * shell seen from far away and the volumetric clouds near the ground, moved here from the main
 * entry in W0); fog and visibility, overcast skies and precipitation follow. It plugs into the
 * viewer through public interfaces only:
 *
 * - a `ViewerExtension`: per-frame update (the shell's drift and fade, the volumetric clouds'
 *   wind, weather anchor and light from `viewer.environmentState`), the frame rate the drift and
 *   the wind need while the view is quiet, the weather and cloud shadow maps before the scene
 *   pass (`beforeRender`), disposal with the viewer;
 * - the volumetric clouds as a post effect in `viewer.postProcessing` (linear stage, order -50);
 * - the shell as a mesh in `viewer.scene`;
 * - the cloud shadows as the viewer's sun occlusion map (`viewer.shadows.occlusion`), set while
 *   the settings want them, so the viewer binds them before each of its renders.
 */
import { Vector2 } from 'three';
import type { GeoViewer, ViewerExtension } from 'terra-viewer';
import { CloudLayer } from './CloudLayer';
import { cloudFrameRate, volumetricCloudFrameRate } from './cloudMotion';
import { VolumetricClouds } from './VolumetricClouds';

const kits = new WeakMap<GeoViewer, WeatherKit>();
const _size = new Vector2();

/**
 * The weather kit of a viewer, created on first use (one per viewer; later calls return the same
 * kit). Disposed with the viewer, or earlier with `kit.dispose()`.
 */
export function weatherKit(viewer: GeoViewer): WeatherKit {
  let kit = kits.get(viewer);
  if (!kit) {
    kit = new WeatherKit(viewer);
    kits.set(viewer, kit);
  }
  return kit;
}

/** Clouds of one viewer (`weatherKit(viewer)`). */
export class WeatherKit {
  /**
   * Clouds (hidden by default: `clouds.visible = true`): an animated layer over the imagery seen
   * from far away, volumetric clouds near the ground (`clouds.set({ volumetric })`; on by
   * default from the GPU tier, `viewer.gpu.clouds.volumetric`).
   */
  readonly clouds: CloudLayer;
  private readonly volumetric: VolumetricClouds;
  private readonly extension: ViewerExtension;
  private disposed = false;

  /** Use `weatherKit(viewer)`. */
  constructor(readonly viewer: GeoViewer) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const kit = this;
    const quality = viewer.gpu.clouds;
    this.clouds = new CloudLayer(viewer.ellipsoid, { volumetric: quality.volumetric });
    this.volumetric = new VolumetricClouds(viewer.renderer, this.clouds, viewer.ellipsoid, quality);
    this.volumetric.onReady = () => viewer.requestRender();
    this.clouds.onChange = () => {
      this.syncShadows();
      viewer.requestRender();
    };
    viewer.scene.add(this.clouds.mesh);
    viewer.postProcessing.add(this.volumetric);
    this.extension = {
      update: (dt) => this.update(dt),
      beforeRender: () => this.volumetric.renderMaps(),
      get frameRate() {
        return kit.frameRate;
      },
      dispose: () => this.dispose(),
    };
    viewer.addExtension(this.extension);
    this.syncShadows();
  }

  /**
   * Frames per second the clouds need while the view is quiet: the shell's drift and the wind
   * of the volumetric clouds move them at most 1.5 px per frame (0 while they hold still).
   */
  get frameRate(): number {
    if (this.disposed) return 0;
    const viewer = this.viewer;
    const height = viewer.environmentState.cameraHeight;
    let rate = 0;
    if (this.clouds.mesh.visible) {
      const o = this.clouds.getOptions();
      rate = cloudFrameRate({
        speedDegPerSec: o.speed,
        layerRadius: viewer.ellipsoid.radii.x + o.height,
        distance: height - o.height,
        fovDeg: viewer.camera.fov,
        viewportHeight: viewer.renderer.domElement.clientHeight,
      });
    }
    if (this.volumetric.visible) {
      // The wind moves the volumetric clouds (0 m/s: they hold still and the view can be still).
      const v = this.clouds.volumetricOptions;
      rate = Math.max(
        rate,
        volumetricCloudFrameRate({
          windSpeed: v.windSpeed,
          cameraHeight: height,
          bottom: v.bottom,
          top: v.bottom + v.thickness,
          fovDeg: viewer.camera.fov,
          viewportHeight: viewer.renderer.domElement.clientHeight,
        }),
      );
    }
    return rate;
  }

  /** Removes the clouds from the viewer and frees them. Called by `viewer.dispose()` too. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    kits.delete(this.viewer);
    this.viewer.removeExtension(this.extension);
    if (this.viewer.shadows.occlusion === this.volumetric.occlusion) this.viewer.shadows.occlusion = null;
    // `remove` disposes the effect.
    this.viewer.postProcessing.remove(this.volumetric);
    this.clouds.mesh.removeFromParent();
    this.clouds.dispose();
  }

  private update(dt: number): void {
    const viewer = this.viewer;
    const env = viewer.environmentState;
    this.clouds.update(dt, env.cameraHeight);
    // A local scene shows nothing around its region: no shell either.
    if (env.localScene) this.clouds.mesh.visible = false;
    const size = viewer.renderer.getDrawingBufferSize(_size);
    this.volumetric.update({
      dt,
      camera: viewer.camera,
      cameraHeight: env.cameraHeight,
      lighting: env.lighting,
      sun: env.sunDirection,
      sunColor: env.sunColor,
      sh: env.skyLight,
      // No sky to draw clouds against: a local scene, or a building on the studio backdrop.
      suppressed: env.localScene || env.studioBackdrop,
      width: size.x,
      height: size.y,
    });
  }

  /** The cloud shadows are the viewer's sun occlusion map while the settings want them. */
  private syncShadows(): void {
    if (this.disposed) return;
    const shadows = this.viewer.shadows;
    // Another map set by the host is left alone when the clouds do not want theirs.
    if (this.volumetric.wantsShadows) shadows.occlusion = this.volumetric.occlusion;
    else if (shadows.occlusion === this.volumetric.occlusion) shadows.occlusion = null;
  }
}
