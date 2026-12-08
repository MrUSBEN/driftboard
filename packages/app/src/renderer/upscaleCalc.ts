/* Pure upscale maths, shared by the Upscale dialog, the export popover and the export in the main process. */
import { resolveSize } from './sizeCalc.ts';

/** A megapixel pick or an exact width × height. */
export type UpSize = { mp?: number; custom?: { w: number; h: number } };
export type Dim = { width: number; height: number };

/** The size to make for one source: megapixels keep its shape, an exact size is taken as it is. */
export function upscaleTo(out: UpSize, src: Dim): { w: number; h: number; mp: number } {
  return resolveSize(out.custom ? { purpose: 'custom', ...out.custom } : { purpose: 'match', mp: out.mp ?? 1 }, { aspect: '16:9', mp: 1, seconds: 5 }, src, 2);
}
export const scaleOf = (to: { w: number; h: number }, src: Dim) => Math.max(to.w / src.width, to.h / src.height);

/** The slot values every method needs for one run. */
export function upscaleValues(method: string, clip: string, to: { w: number; h: number }, src: Dim, model?: string): Record<string, unknown> {
  const values: Record<string, unknown> = { clip, width: to.w, height: to.h };
  if (method === 'upscale-rtx') values.scale = Math.min(4, Math.max(1, Math.ceil(scaleOf(to, src) * 100) / 100));
  if (method === 'upscale-seedvr2') values.resolution = Math.min(to.w, to.h);
  if (method === 'upscale-esrgan' && model) values.upscale_model = model;
  return values;
}

/** How many frames fit in `budget` bytes: the input, the method's own result and the final frames are all held as 32-bit float RGB. */
export function pieceFrames(method: string, src: Dim, to: { w: number; h: number }, budget: number): number {
  const inPx = src.width * src.height, outPx = to.w * to.h;
  const midPx = method === 'upscale-esrgan' ? inPx * 16 : method === 'upscale-rtx' ? inPx * Math.min(4, Math.max(1, scaleOf(to, src))) ** 2 : outPx;
  return Math.max(24, Math.floor(budget / (12 * (inPx + midPx + outPx))));
}

/** Cut `total` frames into pieces of at most `max`, at a clip cut where one is near enough. Returns [first, after-last) pairs. */
export function planPieces(total: number, max: number, cuts: number[] = []): [number, number][] {
  const out: [number, number][] = [];
  let from = 0;
  while (total - from > max) {
    const near = cuts.filter((c) => c > from + max / 3 && c <= from + max && total - c >= 8);
    const to = near.length ? Math.max(...near) : Math.min(from + max, total - 8);
    out.push([from, to]); from = to;
  }
  out.push([from, total]);
  return out;
}
