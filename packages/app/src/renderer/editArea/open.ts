/* Edit area: how it is opened and what is remembered of a finished one (its own file, so anything can open it). */
export interface Rect { x: number; y: number; w: number; h: number }
export interface Settings { grow: number; feather: number; opacity: number; match: number; dx: number; dy: number }
export type OutSize = { mp?: number; custom?: { w: number; h: number } };
export interface AreaRecord { source: string; edit: string; /** PNG, base64 */ mask: string; settings: Settings; prompt: string; keep: boolean; rect: Rect | null; refs: string[]; profileId: string; zoom: boolean; out: OutSize }
export interface EditAreaReq { assetId: string; /** a first selection, in picture pixels */ poly?: { x: number; y: number }[]; /** gets the new picture */ onDone?: (assetId: string) => void; /** instead of a new picture: the changed part as its own transparent picture (Sketch) */ onPatch?: (canvas: HTMLCanvasElement, x: number, y: number) => void }
export const openEditArea = (r: EditAreaReq) => window.dispatchEvent(new CustomEvent('driftboard-edit-area', { detail: r }));
