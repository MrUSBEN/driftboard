/* Sketch tab: tool settings (remembered between sessions). */
export type Tool = 'select' | 'ellsel' | 'lasso' | 'selbrush' | 'smart' | 'move' | 'transform' | 'brush' | 'eraser' | 'fill' | 'text' | 'picker' | 'crop' | 'line' | 'rect' | 'ellipse' | 'triangle';
export interface Opts {
  tool: Tool; color: string; recent: string[];
  size: number; hardness: number; opacity: number;      // brush
  eSize: number; eHardness: number; eOpacity: number;   // eraser
  shapeW: number; fill: boolean; stroke: boolean; step: number;
  /** Resize keeps the proportions, on every handle */ ratio: boolean;
  /** selecting: start new, add to it, take off it */ selMode: 'new' | 'add' | 'sub'; /** selection brush */ qSize: number;
  /** quick selection brush (grows along colour edges, no AI) */ smartMode: 'edges' | 'ai'; sSize: number; sTol: number;
  /** new selections: smooth (anti-aliased) edges, feather in px */ selAA: boolean; selFeather: number;
  /** every finished selection is snapped to the object it points at (SAM3) */ autoSnap: boolean;
  tol: number; fontSize: number; font: string; bold: boolean; italic: boolean;
}
export const DEFAULT_OPTS: Opts = { tool: 'brush', color: '#1f2933', recent: [], size: 8, hardness: 90, opacity: 100, eSize: 24, eHardness: 90, eOpacity: 100, shapeW: 4, fill: false, stroke: true, step: 10, ratio: true, selMode: 'new', qSize: 60, smartMode: 'edges', sSize: 40, sTol: 28, selAA: true, selFeather: 0, autoSnap: true, tol: 32, fontSize: 48, font: 'Inter', bold: false, italic: false };
const KEY = 'driftboard.sketch.opts';
export function loadOpts(): Opts { try { return { ...DEFAULT_OPTS, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return DEFAULT_OPTS; } }
export function saveOpts(o: Opts) { try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* ignore */ } }
export const TOOL_INFO: Record<Tool, { label: string; key: string; hint: string }> = {
  select: { label: 'Select', key: 'M', hint: 'Drag a box to select. Drag inside the selection to move those pixels.' },
  lasso: { label: 'Freehand select', key: 'L', hint: 'Draw around what you want. Right-click the selection: Cut to a new layer, Save as cutout…' },
  ellsel: { label: 'Ellipse select', key: 'N', hint: 'Drag an ellipse to select. Shift = circle, Alt = from the centre.' },
  selbrush: { label: 'Selection brush', key: 'Q', hint: 'Paint the selection; hold Alt to take parts off. Hold Shift and drag sideways to change the size.' },
  smart: { label: 'Quick selection', key: 'A', hint: 'Paint over a thing and let go: the selection grows into it and stops at its edges (no AI). Strokes add; Alt takes parts off. Shift+drag sideways = size.' },
  move: { label: 'Move layer', key: 'V', hint: 'Drag to move the active layer. Shift keeps one direction. Arrow keys nudge.' },
  transform: { label: 'Resize and rotate', key: 'S', hint: 'Drag the handles of the layer (or of the selection): with Keep ratio on every handle keeps the proportions, off they stretch freely (Shift does the opposite), Alt works from the centre. The round handle turns (Shift: 15° steps). Click another layer to take that one.' },
  brush: { label: 'Brush', key: 'B', hint: 'Hold Shift and drag sideways to change the size. Alt+click picks a colour.' },
  eraser: { label: 'Eraser', key: 'E', hint: 'Hold Shift and drag sideways to change the size.' },
  fill: { label: 'Fill bucket', key: 'G', hint: 'Click an area to fill it with the colour. Tolerance decides how alike the colours must be. Works from what you see, fills the active layer.' },
  text: { label: 'Text', key: 'T', hint: 'Click and type: the text sits on its own layer. Click it again to edit. Font, size and colour change the selected text layer. Esc cancels.' },
  picker: { label: 'Colour picker', key: 'I', hint: 'Click to take the colour you see. Drag to look around.' },
  crop: { label: 'Crop canvas', key: 'C', hint: 'Drag the frame or its handles, then Enter or Apply. Nothing is lost: moved-out pixels stay in their layer.' },
  line: { label: 'Line', key: 'U', hint: 'Drag to draw. Shift snaps to 15° steps.' },
  rect: { label: 'Rectangle', key: 'R', hint: 'Drag a corner to corner. Shift = square in whole steps, Alt = from the centre.' },
  ellipse: { label: 'Ellipse / circle', key: 'O', hint: 'Shift = circle that grows in whole steps (set the step below). Alt = from the centre.' },
  triangle: { label: 'Triangle', key: 'W', hint: 'Shift = even triangle in whole steps, Alt = from the centre.' },
};
export const isSel = (t: Tool) => t === 'select' || t === 'ellsel' || t === 'lasso' || t === 'selbrush' || t === 'smart';
export const isShape = (t: Tool) => t === 'line' || t === 'rect' || t === 'ellipse' || t === 'triangle';
export const PALETTE = ['#1f2933', '#ffffff', '#e5484d', '#f76b15', '#f5d90a', '#30a46c', '#12a594', '#0090ff', '#6e56cf', '#e93d82', '#8b5e34', '#8d8d8d'];
