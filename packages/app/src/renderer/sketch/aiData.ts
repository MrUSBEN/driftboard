/* Edit workspace: what an AI edit layer remembers. Kept apart from the engine, so the document model can save it. */
export interface Rect { x: number; y: number; w: number; h: number }
export interface AiSettings { grow: number; feather: number; opacity: number; match: number; dx: number; dy: number }
export type OutSize = { mp?: number; custom?: { w: number; h: number } };
export interface AiResult { job: string; asset?: string; state: 'queued' | 'running' | 'done' | 'failed'; error?: string; pct?: number; /** the part the model saw (Zoom in) */ rect: Rect | null; /** the picture it was made from (a project file) and its size */ source: string; w: number; h: number }
export interface AiData {
  prompt: string; keep: boolean; refs: string[]; profileId: string; zoom: boolean; out: OutSize; /** the model's own settings */ values: Record<string, unknown>;
  settings: AiSettings; /** white where it may change, over the whole source picture; none = all of it */ mask: HTMLCanvasElement | null;
  results: AiResult[]; /** the shown result's asset */ cur: string | null;
  /** where the patch was put, so moving the layer is kept when it is blended again */ px: number; py: number;
  /** a small print of the picture below when it was made */ print?: number[]; /** share of the selection's border the edit runs over */ cut?: number;
}
export type AiFile = Omit<AiData, 'mask'> & { maskFile?: string };
export const cloneAi = (a: AiData): AiData => ({ ...a, refs: [...a.refs], values: structuredClone(a.values), settings: { ...a.settings }, results: a.results.map((r) => ({ ...r })), print: a.print ? [...a.print] : undefined });
export async function aiFiles(a: AiData, id: string, put: (name: string, c: HTMLCanvasElement) => Promise<void>): Promise<AiFile> {
  const { mask, ...rest } = a; let maskFile: string | undefined; if (mask) { maskFile = `m-${id}.png`; await put(maskFile, mask); }
  return { ...rest, results: a.results.map(({ pct: _p, ...r }) => r), maskFile };
}
export async function aiFromFiles(f: AiFile, files: Record<string, string>, load: (b: string) => Promise<HTMLCanvasElement>): Promise<AiData> { const { maskFile, ...rest } = f; const b = maskFile ? files[maskFile] : undefined; return { ...rest, mask: b ? await load(b) : null }; }
