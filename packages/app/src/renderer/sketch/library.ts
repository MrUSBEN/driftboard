/* Sketch library: rough sketches and cut-outs, kept in the project but apart from the project Library
   (only what is sent to the canvas becomes a project picture). Same organising tools as the Library: folders, tags, rename, trash. */
import { useSyncExternalStore } from 'react';
import { api } from '../shared.tsx';
import { canvasB64, canvasFromB64, closeTab, emit as emitDocs, filesToTab, flatten, forgetWritten, store, tabToFiles, thumbOf, uid, type STab } from './model.ts';

export type LibKind = 'sketch' | 'cutout';
export interface LibEntry { id: string; kind: LibKind; name: string; folder?: string; tags?: string[]; note?: string; trashed?: boolean; created: number; updated: number; w: number; h: number; layers?: number; /** the project picture it was started from */ origin?: string; /** the picture it became on the canvas (the last time it was sent) */ sent?: string }
interface Lib { items: LibEntry[]; folders: string[]; thumbs: Record<string, string>; ready: boolean; rev: number }
const L: Lib = { items: [], folders: [], thumbs: {}, ready: false, rev: 0 };
const subs = new Set<() => void>();
const emit = () => { L.rev++; subs.forEach((f) => f()); };
export function useSketchLib(): Lib { useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => L.rev); return L; }
export const lib = () => L;

export function resetLib() { L.items = []; L.folders = []; L.thumbs = {}; L.ready = false; emit(); }
export async function loadLib() {
  try {
    const raw = await api.blobGet('sketch_lib'); const d = raw ? JSON.parse(raw) as { items?: LibEntry[]; folders?: string[] } : {};
    L.items = d.items ?? []; L.folders = d.folders ?? [];
    const th = await api.blobGet('sketch_thumbs'); L.thumbs = th ? JSON.parse(th) : {};
  } catch { L.items = []; L.folders = []; L.thumbs = {}; }
  L.ready = true; emit();
}
let chain: Promise<unknown> = Promise.resolve();
const persist = () => { emit(); chain = chain.then(async () => { await api.blobSet('sketch_lib', JSON.stringify({ items: L.items, folders: L.folders })); await api.blobSet('sketch_thumbs', JSON.stringify(L.thumbs)); }).catch(() => {}); return chain; };
const get = (id: string) => L.items.find((e) => e.id === id);

/** Save an open sketch as a rough sketch (new, or over the one it came from). */
const busy = new WeakMap<STab, Promise<unknown>>();
export function saveTab(t: STab, folder?: string): Promise<LibEntry> { const p = (busy.get(t) ?? Promise.resolve()).catch(() => {}).then(() => writeTab(t, folder)); busy.set(t, p); return p; }
async function writeTab(t: STab, folder?: string): Promise<LibEntry> {
  if (!L.ready) await loadLib();
  t.dirty = false;   // what changes while it is written makes it dirty again
  let out: Awaited<ReturnType<typeof tabToFiles>>; try { out = await tabToFiles(t); } catch (e) { t.dirty = true; throw e; }
  const id = t.savedId ?? uid(); try { await api.sketchSave(id, out.files, out.all); } catch (e) { t.dirty = true; throw e; } out.done();
  const now = Date.now(); let e = get(id);
  if (e) Object.assign(e, { name: t.name, updated: now, w: t.w, h: t.h, layers: t.layers.length, origin: t.origin, trashed: false });
  else { e = { id, kind: 'sketch', name: t.name, folder, created: now, updated: now, w: t.w, h: t.h, layers: t.layers.length, origin: t.origin }; L.items.push(e); }
  L.thumbs[id] = thumbOf(flatten(t));
  t.savedId = id; emitDocs();
  await persist(); return e;
}
export async function saveCutout(c: HTMLCanvasElement, name: string, folder?: string): Promise<LibEntry> {
  const id = uid(); await api.sketchSave(id, { 'cut.png': await canvasB64(c) });
  const now = Date.now(); const e: LibEntry = { id, kind: 'cutout', name, folder, created: now, updated: now, w: c.width, h: c.height };
  L.items.push(e); L.thumbs[id] = thumbOf(c); await persist(); return e;
}
export async function openSketch(e: LibEntry): Promise<STab | null> { const files = await api.sketchLoad(e.id); return filesToTab(files, e.name, e.id); }
export async function cutoutCanvas(e: LibEntry): Promise<HTMLCanvasElement | null> { const b = (await api.sketchLoad(e.id))['cut.png']; return b ? canvasFromB64(b) : null; }
/** A rough sketch flattened onto one picture (to bring into another sketch as a layer). */
export async function sketchFlat(e: LibEntry): Promise<HTMLCanvasElement | null> {
  const t = await openSketch(e); if (!t) return null; const c = flatten(t);
  closeTab(t.key); return c;
}

export function patchEntries(ids: string[], patch: Partial<LibEntry>) { for (const id of ids) { const e = get(id); if (e) Object.assign(e, patch); } return persist(); }
export const renameEntry = (id: string, name: string) => patchEntries([id], { name: name.trim() || 'Untitled' });
export const trashEntries = (ids: string[], on: boolean) => patchEntries(ids, { trashed: on });
export function tagEntries(ids: string[], tags: string[]) { for (const id of ids) { const e = get(id); if (e) e.tags = [...new Set([...(e.tags ?? []), ...tags])]; } return persist(); }
export function moveEntries(ids: string[], folder: string) { const f = clean(folder); if (f) addFolder(f, false); return patchEntries(ids, { folder: f || undefined }); }
export async function purgeEntries(ids: string[]) {
  // the raw results and cut-outs of its AI edits go too, unless something else uses them
  const parts = new Set<string>();
  for (const id of ids) try { const raw = (await api.sketchLoad(id))['doc.json']; if (!raw) continue; const d = JSON.parse(decodeURIComponent(escape(atob(raw)))) as { layers: { ai?: { results: { asset?: string; source: string }[] } }[] }; for (const l of d.layers) for (const r of l.ai?.results ?? []) { if (r.asset) parts.add(r.asset); parts.add(r.source); } } catch { /* no AI edits */ }
  for (const t of store().tabs) if (t.savedId && ids.includes(t.savedId)) { t.savedId = null; t.dirty = true; forgetWritten(t); }   // still open: saved again as its own
  await api.sketchRemove(ids); if (parts.size) await api.partsPurge([...parts]); L.items = L.items.filter((e) => !ids.includes(e.id)); for (const id of ids) delete L.thumbs[id]; return persist();
}
const clean = (f: string) => f.split('/').map((s) => s.trim()).filter(Boolean).join('/');
export function addFolder(path: string, save = true) { const f = clean(path); if (!f) return; const parts = f.split('/'); for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join('/'); if (!L.folders.includes(p)) L.folders.push(p); } if (save) void persist(); }
export function renameFolder(from: string, to: string) {
  const re = (f: string) => (f === from ? to : f.startsWith(from + '/') ? to + f.slice(from.length) : f);
  L.folders = [...new Set(L.folders.map(re))]; for (const e of L.items) if (e.folder) e.folder = re(e.folder); return persist();
}
/** The folder goes, what was inside moves up one level. */
export function removeFolder(path: string) {
  const parent = path.split('/').slice(0, -1).join('/');
  const up = (f: string) => (f === path ? parent : f.startsWith(path + '/') ? (parent ? parent + '/' : '') + f.slice(path.length + 1) : f);
  L.folders = [...new Set(L.folders.filter((f) => f !== path).map(up))]; for (const e of L.items) if (e.folder) e.folder = up(e.folder) || undefined; return persist();
}
export function uniqueEntryName(kind: LibKind, base: string) { const names = new Set(L.items.filter((e) => e.kind === kind).map((e) => e.name)); if (!names.has(base)) return base; for (let i = 2; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`; }
