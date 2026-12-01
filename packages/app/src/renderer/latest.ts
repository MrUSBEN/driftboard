/* The newest generation: its results glow on the canvas until each is clicked, or until the next batch finishes. */
import { useSyncExternalStore } from 'react';
import type { JobView } from './shared.tsx';

let ids: ReadonlySet<string> = new Set();
let key = '';
/** the results of the last batch, also after their glow was clicked away (for "Latest") */
let last: string[] = [];
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const keyOf = (j: JobView) => { try { const p = JSON.parse(j.params) as { prompt?: unknown }; return `${j.profile_id}|${String(p.prompt ?? j.id)}`; } catch { return j.id; } };

/** A generation finished: results of the same prompt join the glow, another one takes it over. */
export function addLatest(j: JobView) {
  const out = j.outputs.map((o) => o.assetId); if (!out.length) return;
  const k = keyOf(j); const same = k === key; key = k;
  ids = new Set([...(same ? ids : []), ...out]); last = [...(same ? last : []), ...out];
  emit();
}
export function seenLatest(assetIds: string[]) { if (!assetIds.some((a) => ids.has(a))) return; ids = new Set([...ids].filter((x) => !assetIds.includes(x))); emit(); }
export function clearLatest() { ids = new Set(); key = ''; last = []; emit(); }
export const useLatest = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => ids);
/** What "Latest" goes to: the last batch, else the newest generated results there are. */
export function latestOf(jobs: JobView[]): string[] {
  if (last.length) return last;
  const done = jobs.filter((j) => j.profile_id && j.status === 'done' && j.outputs.length).sort((a, b) => ((a.finished_at ?? '') < (b.finished_at ?? '') ? 1 : -1));
  if (!done.length) return [];
  const k = keyOf(done[0]!); const out: string[] = [];
  for (const j of done) { if (keyOf(j) !== k) break; out.push(...j.outputs.map((o) => o.assetId)); }
  return out;
}
