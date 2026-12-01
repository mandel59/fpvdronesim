/// <reference lib="webworker" />
/** Solves a course's wind field off the main thread (a few seconds of number crunching). */
import { courseById } from './courses';
import { solveWindGrid } from './wind';

self.onmessage = (e: MessageEvent<{ courseId: string; from: number }>) => {
  const { courseId, from } = e.data;
  const g = solveWindGrid(courseById(courseId), from).toMessage();
  (self as unknown as Worker).postMessage(g, [g.u.buffer, g.v.buffer, g.w.buffer, g.sig.buffer]);
};
