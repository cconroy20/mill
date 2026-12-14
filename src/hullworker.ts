// The hulls of parts, found away from the window: the outlines of a scaled model are made of hulls, and a large
// assembly has thousands of parts. In: [id, positions][] (x, y, z of each vertex of the mesh of a part). Out:
// [id, corners][] (the corners of the hull of each part, x, y, z in turn, or null for points that span no solid).
import { convexHull } from "./hull.ts";

self.onmessage = (ev: MessageEvent) => {
  const out = (ev.data as [string, Float32Array][]).map(([id, p]): [string, Float32Array | null] => [id, convexHull(p)?.positions ?? null]);
  self.postMessage(out, { transfer: out.flatMap(([, c]) => (c ? [c.buffer] : [])) });
};
