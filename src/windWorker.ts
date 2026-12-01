/// <reference lib="webworker" />
/** Solves a course's wind field off the main thread (a few seconds of number crunching). */
import { courseById } from './courses';
import { solveWindGrid } from './wind';

self.onmessage = (e: MessageEvent<{ courseId: string; from: number }>) => {
  const { courseId, from } = e.data;
  const grid = solveWindGrid(courseById(courseId), from).toMessage();
  (self as unknown as Worker).postMessage({ courseId, grid }, [grid.u.buffer, grid.v.buffer, grid.w.buffer, grid.sig.buffer]);
};
