import { describe, expect, it, vi } from 'vitest';
import { Matrix4, PerspectiveCamera, Quaternion, Scene, Vector3, type WebGLRenderer } from 'three';
import { createLayer, HeadRig, Headset } from '../src/headset';
import { gateDirection, makeGate } from '../src/race';

const up = new Vector3(0, 1, 0);
const projection = new PerspectiveCamera(90, 1, .02, 4000).projectionMatrix;
const layer = {
  framebuffer: {}, framebufferWidth: 1600, framebufferHeight: 800,
  getViewport: (view: XRView) => ({ x: view.eye === 'left' ? 0 : 800, y: 0, width: 800, height: 800 }),
} as XRWebGLLayer;
function pose(yaw: number, position = new Vector3(1, 1.68, 2)): XRViewerPose {
  const orientation = new Quaternion().setFromAxisAngle(up, yaw);
  return {
    transform: { position, orientation },
    views: [-.032, .032].map(x => ({
      eye: x < 0 ? 'left' : 'right',
      transform: { matrix: new Matrix4().makeRotationFromQuaternion(orientation).setPosition(position)
        .multiply(new Matrix4().makeTranslation(x, 0, 0)).elements },
      projectionMatrix: projection.elements,
    })),
  } as unknown as XRViewerPose;
}

function eyes(rig: HeadRig): Vector3[] {
  return rig.viewer.cameras.map(eye => new Vector3().setFromMatrixPosition(eye.matrixWorld));
}

describe('headset views', () => {
  it('holds both eyes in front of the goggles regardless of head and aircraft motion', () => {
    const rig = new HeadRig();
    const lens = new PerspectiveCamera();
    lens.position.set(-100, 25, -12);
    lens.rotation.set(.2, 1, .4);
    for (const p of [pose(.1), pose(-1.6, new Vector3(5, 1.2, -4))]) {
      rig.update('goggles', lens, p, layer);
      const [left, right] = eyes(rig);
      expect(rig.viewer.cameras[1].viewport?.toArray()).toEqual([800, 0, 800, 800]);
      expect(left.distanceTo(new Vector3(-.032, 0, 0))).toBeLessThan(1e-6);
      expect(right.distanceTo(new Vector3(.032, 0, 0))).toBeLessThan(1e-6);
    }
  });

  it('mounts the tracked eyes at the stabilized lens, preserving stereo and ignoring room translation', () => {
    const rig = new HeadRig();
    const lens = new PerspectiveCamera();
    lens.position.set(6, 2, -13);
    lens.rotation.set(.3, .8, -.2);
    const original = lens.quaternion.clone();
    rig.update('stereo', lens, pose(.6), layer);
    expect(rig.viewer.quaternion.angleTo(original)).toBeLessThan(1e-6);
    const turned = pose(1.2, new Vector3(2, 1.25, -4));
    rig.update('stereo', lens, turned, layer);
    const [left, right] = eyes(rig);
    expect(left.distanceTo(right)).toBeCloseTo(.064);
    expect(left.clone().lerp(right, .5).distanceTo(lens.position)).toBeLessThan(1e-6);
    const expected = original.clone().multiply(new Quaternion().setFromAxisAngle(up, .6));
    expect(rig.viewer.quaternion.angleTo(expected)).toBeLessThan(1e-6);
    expect(right.sub(left).normalize().distanceTo(new Vector3(1, 0, 0).applyQuaternion(expected))).toBeLessThan(1e-6);
    rig.recenter();
    rig.update('stereo', lens, turned, layer);
    expect(rig.viewer.quaternion.angleTo(original)).toBeLessThan(1e-6);
    expect(lens.quaternion.equals(original)).toBe(true);
  });

  it('tracks the next gate in the direction of gaze independently of aircraft heading', () => {
    const rig = new HeadRig();
    const lens = new PerspectiveCamera();
    const gate = makeGate(new Vector3(0, 0, -10), 0, 2, 2);
    rig.update('stereo', lens, pose(.1), layer);
    expect(gateDirection(gate, rig.viewer)).toBeNull();
    rig.update('stereo', lens, pose(1.3), layer);
    expect(gateDirection(gate, rig.viewer)).toBeCloseTo(0);
    expect(gateDirection(gate, lens)).toBeNull();
  });
});

describe('headset render passes', () => {
  function fixture() {
    const previous = {};
    const renderer = {
      extensions: { has: () => true }, setRenderTargetFramebuffer: vi.fn(),
      getRenderTarget: () => previous, setRenderTarget: vi.fn(), render: vi.fn(),
    };
    const scene = new Scene();
    const headset = new Headset(renderer as unknown as WebGLRenderer, scene, {} as HTMLCanvasElement,
      'goggles', {} as XRSession, {} as XRReferenceSpace, layer);
    const lens = new PerspectiveCamera();
    return { renderer, headset, scene, lens, previous };
  }

  it('reuses a paused mono image, switches in place and removes the HUD on exit', () => {
    const { renderer, headset, scene, lens, previous } = fixture();
    expect(headset.prepare(lens, pose(0))).toBe(lens);
    headset.render(lens, false, true);
    expect(renderer.render).toHaveBeenNthCalledWith(1, scene, lens);
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previous);
    expect(renderer.setRenderTargetFramebuffer).toHaveBeenCalledWith(expect.objectContaining({ isXRRenderTarget: true }), layer.framebuffer);
    headset.render(lens, false, false);
    expect(renderer.render).toHaveBeenCalledTimes(3);
    headset.switchMode();
    expect(headset.prepare(lens, pose(.3))).toBe(headset.rig.viewer);
    headset.render(lens, false, true);
    expect(renderer.render).toHaveBeenLastCalledWith(scene, headset.rig.viewer);
    expect(scene.children).toHaveLength(1);
    headset.switchMode();
    headset.render(lens, false, true);
    expect(renderer.render).toHaveBeenCalledTimes(6);
    headset.switchMode();
    headset.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('restores the compositor even when the mono render fails', () => {
    const { renderer, headset, lens, previous } = fixture();
    renderer.render.mockImplementationOnce(() => { throw new Error('frame'); });
    expect(() => headset.render(lens, true, true)).toThrow('frame');
    expect(renderer.setRenderTarget).toHaveBeenLastCalledWith(previous);
    headset.dispose();
  });

  it('uses a core WebXR framebuffer even on browsers advertising projection layers', async () => {
    vi.stubGlobal('XRWebGLLayer', class {});
    vi.stubGlobal('XRWebGLBinding', class { createProjectionLayer() { throw new Error('not supported'); } });
    try {
      const gl = { makeXRCompatible: vi.fn() };
      const session = { updateRenderState: vi.fn() };
      const lens = new PerspectiveCamera(80, 1, .02, 4000);
      const baseLayer = await createLayer(session as unknown as XRSession, gl as unknown as WebGL2RenderingContext, lens);
      expect(gl.makeXRCompatible).toHaveBeenCalledOnce();
      expect(session.updateRenderState).toHaveBeenCalledWith({ baseLayer, depthNear: .02, depthFar: 4000 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
