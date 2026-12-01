/* Edit area: the open edits (each one is a tab of the Sketch workspace and keeps running while you are elsewhere), how they are opened, and what is
   remembered of them: the finished ones with their picture, the unfinished ones as drafts in the project. */
import { useSyncExternalStore } from 'react';
import { api } from '../shared.tsx';

export interface Rect { x: number; y: number; w: number; h: number }
export interface Settings { grow: number; feather: number; opacity: number; match: number; dx: number; dy: number }
export type OutSize = { mp?: number; custom?: { w: number; h: number } };
export interface AreaRecord { source: string; edit: string; /** PNG, base64 */ mask: string; settings: Settings; prompt: string; keep: boolean; rect: Rect | null; refs: string[]; profileId: string; zoom: boolean; out: OutSize; /** the model's own settings (steps, LoRAs, seed...) */ values?: Record<string, unknown> }
export interface EditAreaReq {
  assetId: string; /** a first selection, in picture pixels */ poly?: { x: number; y: number }[]; /** gets the new picture */ onDone?: (assetId: string) => void;
  /** instead of a new picture: the changed part as its own transparent picture (Sketch). false: nobody takes it any more */ onPatch?: (canvas: HTMLCanvasElement, x: number, y: number) => boolean;
}
export interface AreaResult { job: string; asset?: string; state: 'queued' | 'running' | 'done' | 'failed'; error?: string; rect: Rect | null; pct?: number }
/** An edit that is not kept yet. */
export interface AreaDraft { key: string; assetId: string; open: boolean; updated: number; source: string; mask: string; settings: Settings; prompt: string; keep: boolean; refs: string[]; profileId: string; zoom: boolean; out: OutSize; values: Record<string, Record<string, unknown>>; results: AreaResult[]; cur: string | null }
export interface AreaSession {
  key: string; req: EditAreaReq; draft?: AreaDraft; title: string; running: number; ready: boolean; note?: string;
  /** where the edit is drawn: moved in and out of the Sketch workspace, so nothing is lost when that closes */ el: HTMLDivElement;
  /** the panel it was opened from */ from: string | null;
  ctl?: { step: (d: number) => void; canUndo: () => boolean; canRedo: () => boolean };
}

const S: { list: AreaSession[]; active: string | null; rev: number } = { list: [], active: null, rev: 0 };
const subs = new Set<() => void>();
export const areaChanged = () => { S.rev++; subs.forEach((f) => f()); };
export function useAreas() { useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => S.rev); return S; }
export const areaNow = () => S.list.find((s) => s.key === S.active) ?? null;
export function setActiveArea(key: string | null) { if (S.active !== key) { S.active = key; areaChanged(); } }
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const panelNow = () => { try { return localStorage.getItem('driftboard.panel'); } catch { return null; } };
const showSketch = () => { if (panelNow() !== 'sketch') window.dispatchEvent(new CustomEvent('driftboard-open-panel', { detail: 'sketch' })); };
function start(req: EditAreaReq, draft?: AreaDraft, activate = true, from: string | null = null): AreaSession {
  const el = document.createElement('div'); el.className = 'eaMount';
  const s: AreaSession = { key: draft?.key ?? uid(), req, draft, el, title: 'Edit area', running: 0, ready: false, from };
  S.list = [...S.list, s]; if (activate) S.active = s.key; areaChanged(); return s;
}

/* ---------- drafts ---------- */
let drafts: AreaDraft[] = [], chain: Promise<unknown> = Promise.resolve(), loaded = false;
const writeDrafts = () => { const json = JSON.stringify(drafts); chain = chain.then(() => api.blobSet('area_drafts', json)).catch(() => {}); return chain; };
export function putDraft(d: AreaDraft) { if (!loaded) return; drafts = [...drafts.filter((x) => x.key !== d.key), d].sort((a, b) => a.updated - b.updated).slice(-24); void writeDrafts(); }
export function dropDraft(key: string) { drafts = drafts.filter((x) => x.key !== key); void writeDrafts(); }
/** A project was opened: its unfinished edits come back as tabs. */
export async function loadAreas() {
  loaded = false; S.list = []; S.active = null; areaChanged();
  try { drafts = JSON.parse((await api.blobGet('area_drafts')) ?? '[]') as AreaDraft[]; } catch { drafts = []; }
  loaded = true; for (const d of drafts.filter((x) => x.open)) if (!S.list.some((s) => s.key === d.key)) start({ assetId: d.assetId }, d, false);
}
/** The results of a draft, with what finished while it was closed. */
export async function freshResults(list: AreaResult[]): Promise<AreaResult[]> {
  if (!list.some((r) => !r.asset && r.state !== 'failed')) return list;
  const jobs = await api.jobs();
  return list.map((r): AreaResult => {
    if (r.asset || r.state === 'failed') return r;
    const j = jobs.find((x) => x.id === r.job); if (!j) return { ...r, state: 'failed', error: 'This job is gone.' };
    return j.status === 'done' && j.outputs[0] ? { ...r, state: 'done', asset: j.outputs[0].assetId } : j.status === 'failed' || j.status === 'cancelled' ? { ...r, state: 'failed', error: j.error ?? 'Cancelled' } : r;
  });
}

/** Open a picture in Edit area. An edit of it that is still open, or was closed unfinished, comes back instead. */
export async function openEditArea(req: EditAreaReq): Promise<void> {
  const from = panelNow();
  if (!req.onPatch) {
    const live = S.list.find((s) => !s.req.onPatch && (s.req.assetId === req.assetId || s.draft?.source === req.assetId || s.draft?.results.some((r) => r.asset === req.assetId)));
    if (live) { if (req.onDone) { live.req = { ...live.req, onDone: req.onDone }; live.from = from; } S.active = live.key; areaChanged(); showSketch(); return; }
    for (const d of [...drafts].reverse()) {
      if (S.list.some((s) => s.key === d.key)) continue;
      const results = await freshResults(d.results);
      if (d.source !== req.assetId && d.assetId !== req.assetId && !results.some((r) => r.asset === req.assetId)) continue;
      const s = start({ ...req, assetId: d.assetId }, { ...d, results, cur: results.some((r) => r.asset === req.assetId) ? req.assetId : d.cur }, true, from);
      s.note = 'Your earlier edit of this picture is open again.'; showSketch(); return;
    }
  }
  start(req, undefined, true, from); showSketch();
}
/** Close an edit's tab. `done`: it was kept, nothing is left to come back to. */
export function closeArea(key: string, done = false) {
  const s = S.list.find((x) => x.key === key); if (!s) return;
  S.list = S.list.filter((x) => x.key !== key); if (S.active === key) S.active = null;
  if (done) dropDraft(key); else if (s.draft) putDraft({ ...s.draft, open: false });
  areaChanged();
  if (done && s.req.onDone && s.from && s.from !== 'sketch') window.dispatchEvent(new CustomEvent('driftboard-open-panel', { detail: s.from }));   // back to where the picture is used
}
