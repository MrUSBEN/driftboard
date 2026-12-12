/* Batch cards, without any UI: what a card is, what a new one starts as, and how one change applies to many. */
import type { Draft } from '../shared.tsx';

export interface Card {
  id: string;
  /** the card IS a Create form: model, inputs, prompt, settings */
  draft: Draft;
  /** waiting for or with the LLM (the generations themselves are jobs) */
  run?: { state: 'waiting' | 'writing' | 'failed'; then?: 'generate'; error?: string };
  /** results made outside the job queue (resized pictures) */
  extra?: string[];
  /** the result chosen for "To timeline", "Use as input" and upscaling (the newest when not set) */
  pick?: string;
}
export interface Batch { id: string; name: string; cards: Card[] }
export interface BatchFile { current: string; list: Batch[] }

export const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
export const emptyFile = (): BatchFile => { const id = newId(); return { current: id, list: [{ id, name: 'Batch 1', cards: [] }] }; };
/** What was saved, made safe to use: a wait for the LLM does not outlive the app. */
export function readFile(json: string | null): BatchFile {
  try {
    const f = JSON.parse(json ?? '') as BatchFile;
    if (!f.list?.length) return emptyFile();
    for (const b of f.list) for (const c of b.cards) if (c.run && c.run.state !== 'failed') delete c.run;
    return { current: f.list.some((b) => b.id === f.current) ? f.current : f.list[0]!.id, list: f.list };
  } catch { return emptyFile(); }
}

export type CardKind = 'image' | 'video' | 'audio' | 'text';
/** What a card was made around: its first input. */
export function cardInput(c: Card): string | undefined { return c.draft.pool?.[0] ?? Object.values(c.draft.inputs).flat()[0]; }
export function cardKind(c: Card, kindOf: (id: string) => string | undefined): CardKind {
  const a = cardInput(c); return a ? (kindOf(a) as CardKind | undefined) ?? 'image' : 'text';
}

/** A shared line added after what the user wrote (never after the LLM's version of it, which is written again from this). */
export function addLine(base: string, line: string): string {
  const a = base.trim().replace(/[,\s]+$/, ''), b = line.trim();
  if (!b) return base; if (!a) return b;
  return /[.!?]$/.test(a) ? `${a} ${b}` : `${a}, ${b}`;
}

/** The value every card has, or `mixed`. */
export function shared<T>(values: T[]): { value: T | undefined; mixed: boolean } {
  const first = JSON.stringify(values[0]);
  return values.every((v) => JSON.stringify(v) === first) ? { value: values[0], mixed: false } : { value: undefined, mixed: true };
}

/** Cards dragged onto another one take its place: after it when they come from before it, else before it (null = to the end). */
export function moveTo(cards: Card[], ids: Set<string>, targetId: string | null): Card[] {
  if (targetId && ids.has(targetId)) return cards;
  const moving = cards.filter((c) => ids.has(c.id)), rest = cards.filter((c) => !ids.has(c.id));
  if (!moving.length) return cards;
  let at = rest.length;
  if (targetId) {
    const i = rest.findIndex((c) => c.id === targetId);
    if (i >= 0) at = cards.indexOf(moving[0]!) < cards.findIndex((c) => c.id === targetId) ? i + 1 : i;
  }
  rest.splice(at, 0, ...moving);
  return rest;
}
