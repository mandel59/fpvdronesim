import { Scene } from 'three';
import { onTestFinished, vi } from 'vitest';
import type { Course } from '../src/courses';
import { DEFAULT_GATE_SIZE } from '../src/track';
import { buildWorld, disposeWorld } from '../src/world';

/** Use the application's complete terrain and contacts. Only texture painting needs a DOM. */
export function renderedWorld(course: Course) {
  const noop = () => {};
  const ctx = {
    scale: noop, translate: noop, rotate: noop, save: noop, restore: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop, arc: noop,
    fill: noop, stroke: noop, fillRect: noop, fillText: noop,
  };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const scene = new Scene();
  const world = buildWorld(scene, course, DEFAULT_GATE_SIZE);
  onTestFinished(() => disposeWorld(scene, world));
  return world;
}
