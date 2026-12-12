/* What a card has made and what it is doing, worked out from the jobs tagged with it. */
import type { Asset, JobView, StoryView } from '../shared.tsx';
import type { Card } from './model.ts';

export interface CardJobs { running: JobView[]; queued: number; failed?: string; done: string[] }
/** Jobs by the card they were queued for. */
export function jobsByCard(jobs: JobView[]): Map<string, CardJobs> {
  const out = new Map<string, CardJobs>();
  for (const j of [...jobs].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const id = /"__batch":"([\w-]+)"/.exec(j.params)?.[1]; if (!id) continue;
    let e = out.get(id); if (!e) out.set(id, e = { running: [], queued: 0, done: [] });
    if (j.status === 'done') { e.done.push(...j.outputs.map((o) => o.assetId)); e.failed = undefined; }
    else if (j.status === 'running') e.running.push(j); else if (j.status === 'queued') e.queued++; else if (j.status === 'failed') e.failed = j.error ?? 'Failed';
  }
  return out;
}
export const resultsOf = (c: Card, j: CardJobs | undefined, assets: Map<string, Asset>, meta: StoryView['meta']) =>
  [...new Set([...(j?.done ?? []), ...(c.extra ?? [])])].filter((id) => assets.has(id) && !meta[id]?.trashed);
/** The result that stands for the card: the chosen one, else the newest. */
export const pickOf = (c: Card, results: string[]) => (c.pick && results.includes(c.pick) ? c.pick : results[results.length - 1]);

export interface Status { word: string; tone: 'ok' | 'warn' | 'bad' | 'run' | ''; pct?: number; title?: string; busy: boolean }
export function statusOf(c: Card, j: CardJobs | undefined, progress: Record<string, number>, results: number, written: boolean, blocker: string | undefined): Status {
  if (c.run?.state === 'writing') return { word: 'Writing…', tone: 'warn', busy: true };
  if (c.run?.state === 'waiting') return { word: 'Waiting to write', tone: 'warn', busy: true };
  const r = j?.running[0];
  if (r) { const pct = progress[r.id] ?? r.progress ?? 0; return { word: `Running ${Math.round(pct * 100)}%`, tone: 'run', pct, busy: true }; }
  if (j?.queued) return { word: j.queued > 1 ? `Queued ×${j.queued}` : 'Queued', tone: 'run', busy: true };
  if (c.run?.state === 'failed') return { word: c.run.error ?? 'Failed', tone: 'bad', title: c.run.error, busy: false };
  if (j?.failed) return { word: 'Failed', tone: 'bad', title: j.failed, busy: false };
  if (results) return { word: `Done · ${results}`, tone: 'ok', busy: false };
  if (blocker) return { word: blocker, tone: '', busy: false };
  return { word: written ? 'Prompt written' : 'Ready', tone: written ? 'ok' : '', busy: false };
}
