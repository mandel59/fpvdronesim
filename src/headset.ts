import { tr } from './i18n';
import * as THREE from 'three';
import { GOGGLE_ASPECTS, type Settings } from './settings';

export type HeadsetMode = 'goggles' | 'stereo';
export const HEADSET_NAMES = {
  get goggles() { return tr('goggles'); },
  get stereo() { return tr('stereo'); },
};

/** Keep the FPV lens, the centre of the viewer and the eyes separate. */
export class HeadRig {
  readonly origin = new THREE.Group();
  readonly viewer = new THREE.ArrayCamera();
  private neutral = new THREE.Quaternion();
  private head = new THREE.Quaternion();
  private centerNext = true;

  recenter(): void { this.centerNext = true; }

  update(mode: HeadsetMode, lens: THREE.PerspectiveCamera, pose: XRViewerPose, layer: XRWebGLLayer): void {
    const { position, orientation } = pose.transform;
    const head = this.head.copy(orientation);
    const { origin, viewer } = this;
    if (mode === 'stereo') {
      if (this.centerNext) {
        this.neutral.copy(head).invert();
        this.centerNext = false;
      }
      origin.quaternion.multiplyQuaternions(lens.quaternion, this.neutral);
      viewer.position.copy(lens.position);
      viewer.quaternion.multiplyQuaternions(origin.quaternion, head);
      // The guide uses the headset's field of view, even with a wide FPV lens.
      viewer.projectionMatrix.fromArray(pose.views[0].projectionMatrix);
    } else {
      // A head-fixed screen. Remove the tracked pose from the pair of eyes.
      origin.quaternion.copy(head).invert();
      viewer.position.set(0, 0, 0);
      viewer.quaternion.identity();
    }
    // Cancel room translation at the centre of the eyes, retaining the actual
    // eye separation. Leaning forward must not push the camera through a wall.
    origin.position.copy(position).applyQuaternion(origin.quaternion).negate().add(viewer.position);
    const eyes = viewer.cameras;
    while (eyes.length > pose.views.length) origin.remove(eyes.pop()!);
    for (let i = 0; i < pose.views.length; i++) {
      const view = pose.views[i];
      const viewport = layer.getViewport(view)!;
      if (!eyes[i]) {
        const eye = new THREE.PerspectiveCamera(90, 1, lens.near, lens.far);
        eye.viewport = new THREE.Vector4();
        eye.matrixAutoUpdate = false;
        origin.add(eye);
        eyes.push(eye);
      }
      const eye = eyes[i];
      eye.viewport!.set(viewport.x, viewport.y, viewport.width, viewport.height);
      eye.matrix.fromArray(view.transform.matrix);
      eye.projectionMatrix.fromArray(view.projectionMatrix);
      eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
    }
    origin.updateMatrixWorld(true);
    viewer.updateMatrixWorld();
  }
}

const DISTANCE = 2;
const STEREO_HUD_WIDTH = 2 * DISTANCE * Math.tan(THREE.MathUtils.degToRad(38)) * .8;

// Three r187 exposes this hook for an externally owned framebuffer (also used
// by its WebXRManager), but @types/three omits it.
type XRRenderer = THREE.WebGLRenderer & {
  setRenderTargetFramebuffer(target: THREE.WebGLRenderTarget, framebuffer: WebGLFramebuffer): void;
};

/** Use the WebXR core layer explicitly. Automatic XRProjectionLayer selection
 * can leave Chrome + SteamVR waiting indefinitely for the first image. */
export async function createLayer(session: XRSession, gl: WebGLRenderingContext | WebGL2RenderingContext,
                                  lens: THREE.PerspectiveCamera): Promise<XRWebGLLayer> {
  await gl.makeXRCompatible();
  const layer = new XRWebGLLayer(session, gl, {
    framebufferScaleFactor: .7, antialias: false, depth: true, ignoreDepthValues: true,
  });
  session.updateRenderState({ baseLayer: layer, depthNear: lens.near, depthFar: lens.far });
  return layer;
}

/** Owns the resources for just one immersive session. */
export class Headset {
  readonly rig = new HeadRig();
  private readonly screen = new THREE.Scene();
  private readonly plane = new THREE.PlaneGeometry();
  private readonly goggleAspect: number;
  private readonly video = new THREE.Mesh(this.plane, new THREE.MeshBasicMaterial());
  private readonly osd: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly texture: THREE.CanvasTexture;
  private readonly output: THREE.WebGLRenderTarget;
  private buffer?: THREE.WebGLRenderTarget;
  private refresh = true;

  constructor(private renderer: THREE.WebGLRenderer, private world: THREE.Scene,
              canvas: HTMLCanvasElement, public mode: HeadsetMode, readonly session: XRSession,
              readonly space: XRReferenceSpace, private layer: XRWebGLLayer, video: Settings['video']) {
    this.output = Object.assign(new THREE.WebGLRenderTarget(layer.framebufferWidth, layer.framebufferHeight, {
      colorSpace: THREE.SRGBColorSpace,
    }), { isXRRenderTarget: true });
    // The diagonal subtends the selected angle at the centre of the eyes.
    this.goggleAspect = GOGGLE_ASPECTS[video.goggleAspect];
    const diagonal = 2 * DISTANCE * Math.tan(THREE.MathUtils.degToRad(video.goggleFov) / 2);
    const height = diagonal / Math.hypot(this.goggleAspect, 1);
    this.video.scale.set(height * this.goggleAspect, height, 1);
    this.video.position.z = -DISTANCE;
    this.screen.add(this.video);
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = THREE.LinearFilter;
    this.osd = new THREE.Mesh(this.plane, new THREE.MeshBasicMaterial({
      map: this.texture, transparent: true, depthTest: false, depthWrite: false,
      fog: false, toneMapped: false,
    }));
    this.osd.renderOrder = 1000;
    this.placeDisplay();
  }

  get aspect(): number {
    return this.mode === 'goggles' ? this.goggleAspect : 16 / 9;
  }

  private placeDisplay(): void {
    if (this.mode === 'goggles') {
      this.screen.add(this.osd);
      this.osd.scale.copy(this.video.scale);
    } else {
      this.world.add(this.osd);
      this.osd.scale.set(STEREO_HUD_WIDTH, STEREO_HUD_WIDTH / this.aspect, 1);
    }
    this.refresh = true;
    this.rig.recenter();
  }

  switchMode(): void {
    const previous = this.aspect;
    this.mode = this.mode === 'goggles' ? 'stereo' : 'goggles';
    // WebGL texture storage is immutable. Reallocate on the next HUD upload
    // when switching between a 4:3 feed and the wide stereo overlay.
    if (previous !== this.aspect) this.texture.dispose();
    this.placeDisplay();
  }

  /** Prepare before drawing the HUD so the arrow follows the current gaze. */
  prepare(lens: THREE.PerspectiveCamera, pose: XRViewerPose): THREE.PerspectiveCamera {
    this.rig.update(this.mode, lens, pose, this.layer);
    const viewer = this.rig.viewer;
    this.osd.quaternion.copy(viewer.quaternion);
    this.osd.position.copy(viewer.position);
    this.osd.translateZ(-DISTANCE);
    return this.mode === 'stereo' ? viewer : lens;
  }

  render(lens: THREE.PerspectiveCamera, changed: boolean, hudChanged: boolean): void {
    const r = this.renderer;
    if (hudChanged) this.texture.needsUpdate = true;
    const target = r.getRenderTarget();
    try {
      if (this.mode === 'goggles' && (changed || this.refresh)) {
        if (!this.buffer) {
          // Preserve highlights until the screen material applies tone mapping.
          const hdr = r.extensions.has('EXT_color_buffer_float');
          this.buffer = new THREE.WebGLRenderTarget(Math.round(900 * this.goggleAspect), 900, {
            type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType, samples: 2,
          });
          this.video.material.map = this.buffer.texture;
        }
        r.setRenderTarget(this.buffer);
        r.render(this.world, lens);
        this.refresh = false;
      }
      // The layer's opaque framebuffer is valid only inside this XR frame.
      (r as XRRenderer).setRenderTargetFramebuffer(this.output, this.layer.framebuffer);
      r.setRenderTarget(this.output);
      r.render(this.mode === 'goggles' ? this.screen : this.world, this.rig.viewer);
    } finally {
      r.setRenderTarget(target);
    }
  }

  dispose(): void {
    this.osd.removeFromParent();
    this.plane.dispose();
    this.video.material.dispose();
    this.buffer?.dispose();
    this.output.dispose();
    this.texture.dispose();
    this.osd.material.dispose();
  }
}
