/*
 * Project history and clean-up (main side): gathers who holds which file, builds the history (core/history.ts),
 * clears files (recipe and a small picture kept) and makes cleared files again.
 * Nothing here knows about a particular tab: films and running jobs are firm holds, and any other saved part of the
 * project (story, edit, assistant...) that names a file holds it too, found by scanning what the project stores.
 */
import * as path from 'node:path';
import { promises as fsp } from 'node:fs';
import { buildHistory, historyFacts, isPurged, HELPER_OPS, type BoardItem, type Hold, type HAsset, type History, type Project } from '@driftboard/core';

/** Saved parts of a project that are not "a use": the canvas (cleaned up with the files), Library names, caches, logs. */
const NOT_A_HOLD = new Set(['board_item', 'board_edge', 'board_view', 'asset_meta', 'library_folders', 'timeline_model', 'drift_measures', 'exports', 'history_keep', 'history_cleared', 'sketch_thumbs']);
/** Friendly names for where a file is held. */
const WHERE: [RegExp, string][] = [[/^(sketch|edit|area)/, 'An Edit document'], [/^chat/, 'Assistant chat'], [/^batches/, 'A Batch card']];
/** Left from the old Story and Auto screens: no screen shows it any more, so it holds nothing. */
const OLD_STORY = /^(ms_|manual|scene|shot|story|bible|film_blocks|characters|director|chains)/;
const whereOf = (key: string) => WHERE.find(([re]) => re.test(key))?.[1] ?? `Project data (${key})`;
const HEX = /[0-9a-f]{64}/g;

/** Takes are options to pick from, not uses: only the pick holds a file. */
function withoutTakes(json: string): string {
  if (!json.includes('"takes"') && !json.includes('"extra"')) return json;
  try { return JSON.stringify(JSON.parse(json), (k, v) => (k === 'takes' || k === 'extra' ? undefined : v)); } catch { return json; }
}

export interface HistoryView extends History {
  /** per asset: canvas group name, whether it is on the canvas */
  place: Record<string, { group?: string; onCanvas: boolean; folder?: string }>;
  keep: string[];
}

export function loadKeep(p: Project): Set<string> { try { return new Set(JSON.parse(p.loadBlob('history_keep') ?? '[]') as string[]); } catch { return new Set(); } }
export function saveKeep(p: Project, s: Set<string>) { p.saveBlob('history_keep', JSON.stringify([...s])); }

/** Who needs which file right now. `extra` comes from the window (inputs of an open Create form). */
export function holdsOf(p: Project, extra: Hold[] = []): Hold[] {
  const live = new Set(p.db.all<{ id: string; meta: string }>('SELECT id, meta FROM assets').filter((a) => !isPurged(a)).map((a) => a.id));
  const out: Hold[] = [...extra.filter((h) => live.has(h.assetId))];
  // films: everything on any timeline of the project
  try {
    const m = JSON.parse(p.loadTimeline() ?? '{}') as { timelines?: { name?: string; clips?: { assetId?: string }[] }[] };
    for (const t of m.timelines ?? []) for (const c of t.clips ?? []) if (c.assetId && live.has(c.assetId)) out.push({ assetId: c.assetId, why: `Film "${t.name ?? 'Main'}"`, hard: true });
  } catch { /* no timeline yet */ }
  for (let i = out.length - 1; i > 0; i--) if (out.findIndex((h) => h.assetId === out[i]!.assetId && h.why === out[i]!.why) < i) out.splice(i, 1);
  // jobs that still wait or run
  for (const r of p.db.all<{ asset_id: string }>("SELECT i.asset_id FROM job_inputs i JOIN jobs j ON j.id = i.job_id WHERE j.status IN ('queued','running')")) out.push({ assetId: r.asset_id, why: 'A waiting or running job needs it', hard: true });
  // anything else the project keeps that names a file
  const seen = new Set<string>();
  const scan = (key: string, json: string) => { for (const id of withoutTakes(json).match(HEX) ?? []) if (live.has(id) && !seen.has(key + id)) { seen.add(key + id); out.push({ assetId: id, why: whereOf(key) }); } };
  for (const r of p.db.all<{ collection: string; json: string }>('SELECT collection, json FROM docs')) if (!NOT_A_HOLD.has(r.collection) && !OLD_STORY.test(r.collection)) scan(r.collection, r.json);
  for (const r of p.db.all<{ key: string; value: string }>('SELECT key, value FROM meta')) if (!NOT_A_HOLD.has(r.key) && !OLD_STORY.test(r.key) && !/^(schema|project)/.test(r.key)) scan(r.key, r.value);
  return out;
}

/** Where each asset sits on the canvas: its group (folded groups by their members, open ones by position). */
function placesOf(p: Project): Map<string, { group?: string; onCanvas: boolean }> {
  const items = p.board.items(), groups = items.filter((i) => i.kind === 'group');
  const out = new Map<string, { group?: string; onCanvas: boolean }>();
  for (const it of items) {
    if (it.kind !== 'asset' || !it.ref) continue;
    const cx = it.x + (it.w ?? 180) / 2, cy = it.y + (it.h ?? 130) / 2;
    const g = groups.find((gr) => gr.collapsed ? gr.members?.includes(it.id) : cx > gr.x && cx < gr.x + (gr.w ?? 520) && cy > gr.y && cy < gr.y + (gr.h ?? 360));
    out.set(it.ref, { group: g?.text || (g ? 'Group' : undefined), onCanvas: true });
  }
  return out;
}

export function historyView(p: Project, extra: Hold[] = []): HistoryView {
  const facts = historyFacts(p.db), meta = new Map(p.story.allMeta()), places = placesOf(p), keep = loadKeep(p);
  const assets: HAsset[] = facts.assets.map((a) => {
    const m = meta.get(a.id), pl = places.get(a.id);
    return { ...a, named: !!(m?.name || m?.tags?.length || m?.note), folder: m?.folder, group: pl?.group, onCanvas: !!pl, trashed: !!m?.trashed };
  });
  const h = buildHistory(assets, facts.jobs, holdsOf(p, extra), keep);
  const place: HistoryView['place'] = {};
  for (const a of assets) if (!a.purged) place[a.id] = { group: a.group, onCanvas: !!a.onCanvas, folder: a.folder };
  return { ...h, place, keep: [...keep] };
}

/** Files that the clean-up would clear as it stands (for the status bar). */
export function clearable(p: Project): { bytes: number; count: number } {
  const h = historyView(p); let bytes = 0, count = 0;
  for (const s of Object.values(h.assets)) if (s.pre) { bytes += s.bytes; count++; }
  return { bytes, count };
}

export interface ClearDeps { poster: (id: string) => Promise<unknown>; changed: () => void; warn: (m: string) => void }
/**
 * Clear files for good: the file leaves the disk, its recipe (the job) and a small picture stay, so it can be made again.
 * Files in a film or needed by a waiting or running job are never cleared, whatever the window sent.
 * The canvas forgets them; a canvas group left with nothing in it goes too.
 */
export async function clearFiles(p: Project, ids: string[], extra: Hold[], d: ClearDeps): Promise<{ cleared: number; bytes: number; skipped: number }> {
  const h = historyView(p, extra);
  // everything else may be cleared on purpose: the window asked first
  const go = [...new Set(ids)].filter((id) => { const s = h.assets[id]; return !!s && !s.locked; });
  const gone: string[] = []; let bytes = 0;
  for (const id of go) {
    try {
      await d.poster(id).catch(() => null);   // the small picture the Cleared view shows
      const a = p.assets.get(id)!; bytes += a.bytes;
      await p.assets.purge(id); gone.push(id);
      await fsp.rm(path.join(p.dir, 'proxies', `${id}.mp4`), { force: true });
    } catch (e) { d.warn(`could not clear ${id.slice(0, 8)}: ${(e as Error).message}`); }
  }
  if (gone.length) {
    const set = new Set(gone);
    p.docs.batch('Clean up', () => {
      const items = p.board.items();
      const removed = items.filter((i) => i.kind === 'asset' && i.ref && set.has(i.ref));
      const removedIds = new Set(removed.map((i) => i.id));
      const left = items.filter((i) => i.kind !== 'group' && !removedIds.has(i.id));
      const inside = (g: BoardItem, it: BoardItem) => g.collapsed ? !!g.members?.includes(it.id) : (() => { const cx = it.x + (it.w ?? 180) / 2, cy = it.y + (it.h ?? 130) / 2; return cx > g.x && cx < g.x + (g.w ?? 520) && cy > g.y && cy < g.y + (g.h ?? 360); })();
      const emptied = items.filter((g) => g.kind === 'group' && removed.some((r) => inside(g, r)) && !left.some((it) => inside(g, it))).map((g) => g.id);
      if (removed.length || emptied.length) p.board.remove([...removedIds, ...emptied]);
      p.story.forgetTakes(gone); p.manual.forget(gone);
    });
    const at = new Date().toISOString();
    let log: Record<string, string> = {}; try { log = JSON.parse(p.loadBlob('history_cleared') ?? '{}') as Record<string, string>; } catch { /* new */ }
    for (const id of gone) log[id] = at;
    p.saveBlob('history_cleared', JSON.stringify(log));
    const keep = loadKeep(p); let k = false; for (const id of gone) k = keep.delete(id) || k; if (k) saveKeep(p, keep);
    d.changed();
  }
  return { cleared: gone.length, bytes, skipped: ids.length - gone.length };
}

export interface ClearedItem { id: string; kind: string; bytes: number; cleared: string | null; jobId: string | null; profileId: string | null; prompt?: string; canMake: boolean; why?: string; missing: string[] }
/** Files that were cleared (or deleted forever) and how each can be made again. */
export function clearedList(p: Project, known: (profileId: string) => boolean): ClearedItem[] {
  let log: Record<string, string> = {}; try { log = JSON.parse(p.loadBlob('history_cleared') ?? '{}') as Record<string, string>; } catch { /* none */ }
  const facts = historyFacts(p.db), purged = new Map(facts.assets.filter((a) => a.purged).map((a) => [a.id, a])), live = new Set(facts.assets.filter((a) => !a.purged).map((a) => a.id));
  const out: ClearedItem[] = [];
  for (const a of purged.values()) {
    const j = facts.jobs.find((x) => x.status === 'done' && x.outputs.includes(a.id));
    const helper = !!j && (j.kind === 'guide' || j.kind === 'extract' || (j.kind === 'edit' && !!j.op && HELPER_OPS.has(j.op)));
    if (helper) continue;   // working copies are made again by the app when needed
    const missing = j ? j.inputs.filter((i) => !live.has(i)) : [];
    const canMake = !!j?.profileId && known(j.profileId) && !missing.length;
    const why = !j ? 'Your own file: it has no recipe' : !j.profileId ? 'An edit: make it again from its source' : !known(j.profileId) ? `The model setup "${j.profileId}" is not installed` : missing.length ? `Needs ${missing.length} cleared ${missing.length === 1 ? 'file' : 'files'} first` : undefined;
    out.push({ id: a.id, kind: a.kind, bytes: a.bytes, cleared: log[a.id] ?? null, jobId: j?.id ?? null, profileId: j?.profileId ?? null, prompt: j?.prompt, canMake, why, missing });
  }
  return out.sort((x, y) => (y.cleared ?? '').localeCompare(x.cleared ?? ''));
}
