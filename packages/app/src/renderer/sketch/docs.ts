/* Edit workspace: opening pictures, saving by itself, and what was open last time. Works whether or not the workspace is on screen. */
import { useEffect } from 'react';
import { api } from '../shared.tsx';
import { addLayer, closeTab, g2, loadImage, mkCanvas, newTab, onChange, resetAll, store, type SLayer, type STab } from './model.ts';
import { lib, loadLib, openSketch, resetLib, saveTab } from './library.ts';
import { defFeather, picture, watchJobs, blend } from './ai.ts';
import type { AiData, AiResult, AiSettings, OutSize, Rect } from './aiData.ts';

/* ---------- asked for from elsewhere (menus, inputs) ---------- */
export interface EditReq { ids: string[]; /** a place that waits for the picture */ use?: STab['use'] }
let pending: EditReq[] = [];
const panelNow = () => { try { return localStorage.getItem('driftboard.panel'); } catch { return null; } };
export const takePending = () => { const p = pending; pending = []; return p; };
/** Open pictures in the Edit workspace: one gets its own document (or its earlier edit), several become layers of one. */
export function openEdit(ids: string[], done?: (assetId: string) => void) {
  pending.push({ ids, use: done ? { done, from: panelNow() } : undefined });
  if (panelNow() !== 'sketch') window.dispatchEvent(new CustomEvent('driftboard-open-panel', { detail: 'sketch' }));
  window.dispatchEvent(new Event('driftboard-edit-open'));
}
export async function imageOf(assetId: string) { const d = await api.assetData(assetId); if (!d) throw new Error('That picture could not be read.'); return loadImage(`data:${d.mime};base64,${d.b64}`); }
/** A document that starts from a project picture. */
export async function docOf(assetId: string, name: string): Promise<STab> {
  const img = await imageOf(assetId), c = mkCanvas(img.width, img.height); g2(c).drawImage(img, 0, 0);
  return newTab({ name, w: img.width, h: img.height, paper: null, canvas: c, layerName: name, origin: assetId });
}

/* ---------- edits made before the workspaces were one ---------- */
interface OldEdit { source: string; mask: string; settings: AiSettings; prompt: string; keep: boolean; refs: string[]; profileId: string; zoom: boolean; out?: OutSize }
async function aiLayerFrom(t: STab, o: OldEdit, results: AiResult[], cur: string | null, values: Record<string, unknown>): Promise<SLayer> {
  const i = await loadImage('data:image/png;base64,' + o.mask), mask = mkCanvas(i.width, i.height); g2(mask).drawImage(i, 0, 0);
  const l = addLayer(t, { name: o.prompt.trim().slice(0, 32) || 'AI edit', canvas: mkCanvas(1, 1), x: 0, y: 0, label: 'AI edit' });
  l.ai = { prompt: o.prompt, keep: o.keep, refs: o.refs, profileId: o.profileId, zoom: o.zoom, out: o.out ?? {}, values, settings: { ...{ grow: 0, feather: defFeather(Math.min(t.w, t.h)), opacity: 1, match: 1, dx: 0, dy: 0 }, ...o.settings }, mask, results, cur, px: 0, py: 0 } satisfies AiData;
  if (cur) await blend(l); return l;
}
/** A finished edit of the old Edit area, as a document with its AI layer. */
export async function docOfRecord(assetId: string, name: string): Promise<STab | null> {
  const rec = await api.areaRecord(assetId); if (!rec) return null;
  try {
    await picture(rec.source); const t = await docOf(rec.source, name);
    await aiLayerFrom(t, rec, [{ job: 'kept', asset: rec.edit, state: 'done', rect: rec.rect as Rect | null, source: rec.source, w: t.w, h: t.h }], rec.edit, rec.values ?? {});
    return t;
  } catch { return null; }
}
/** Unfinished edits of the old Edit area become documents in the library. */
async function moveDrafts() {
  let list: (OldEdit & { key: string; assetId: string; values?: Record<string, Record<string, unknown>>; results: { job: string; asset?: string; state: AiResult['state']; error?: string; rect: Rect | null }[]; cur: string | null })[] = [];
  try { list = JSON.parse((await api.blobGet('area_drafts')) ?? '[]'); } catch { /* none */ }
  if (!list.length) return;
  for (const d of list) try {
    const t = await docOf(d.source, 'Edit'); await aiLayerFrom(t, d, d.results.map((r) => ({ ...r, source: d.source, w: t.w, h: t.h })), d.cur, d.values?.[d.profileId] ?? {});
    await saveTab(t); closeTab(t.key);
  } catch { /* its picture is gone */ }
  await api.blobSet('area_drafts', '[]');
}

/* ---------- saving ---------- */
/** Something in it is worth keeping (not an untouched blank page or picture). */
export const worthSaving = (t: STab) => !!t.savedId || t.undo.some((a) => a.label !== 'Select' && a.label !== 'Deselect') || t.layers.some((l) => l.ai);
let project: string | null = null, timer: ReturnType<typeof setTimeout> | undefined, saving = false;
async function saveAll() {
  if (saving) return void (timer = setTimeout(() => void saveAll(), 1500));
  saving = true; const p = project;
  try { for (const t of [...store().tabs]) if (p === project && t.dirty && worthSaving(t)) try { await saveTab(t); } catch { /* the next change tries again */ } if (p === project && restored) await api.blobSet('edit_open', JSON.stringify({ ids: store().tabs.map((t) => t.savedId).filter(Boolean), active: store().tabs.find((t) => t.key === store().active)?.savedId ?? null })); }
  finally { saving = false; }
}
let openSig = '';
function changed() { const sig = store().tabs.map((t) => t.savedId ?? t.key).join() + store().active; if (!store().tabs.some((t) => t.dirty && worthSaving(t)) && sig === openSig) return; openSig = sig; clearTimeout(timer); timer = setTimeout(() => void saveAll(), 2000); }
export async function saveAndClose(t: STab) { if (t.dirty && worthSaving(t)) await saveTab(t); closeTab(t.key); }

/* ---------- what was open ---------- */
let restored = false, restoring: Promise<void> | null = null;
/** The documents that were open in this project (once, when the workspace is first shown). */
export async function restoreOpen(): Promise<void> {
  while (!project) await new Promise((r) => setTimeout(r, 30));   // the app says which project this is right after the first screen
  if (restored) return;
  if (restoring) return restoring;
  const run = (async () => {
    const p = project; if (!lib().ready) await loadLib(); await moveDrafts();
    try { const o = JSON.parse((await api.blobGet('edit_open')) ?? '{}') as { ids?: string[]; active?: string | null }; for (const id of o.ids ?? []) { if (p !== project) return; const e = lib().items.find((x) => x.id === id && !x.trashed); if (e && !store().tabs.some((t) => t.savedId === id)) await openSketch(e); } const a = store().tabs.find((t) => t.savedId === o.active); if (a) store().active = a.key; } catch { /* nothing was open */ }
    if (p === project) restored = true;
  })();
  restoring = run; try { await run; } finally { if (restoring === run) restoring = null; }
}
/** Mounted once in the app. */
export function EditHost({ projectDir }: { projectDir: string }) {
  useEffect(() => { clearTimeout(timer); project = projectDir; restored = false; restoring = null; pending = []; resetAll(); resetLib(); void loadLib(); }, [projectDir]);
  useEffect(() => { const a = watchJobs(), b = onChange(changed); return () => { a(); b(); }; }, []);
  return null;
}
