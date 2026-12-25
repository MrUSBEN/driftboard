/*
 * Project history: every generation, edit and import as one flow, with what each file is for now.
 * Pure: the app gathers the facts (assets, jobs, who holds which file) and this works out the labels,
 * the rows of the flow chart and what clearing a set of files would touch.
 */
import type { Db } from './db.ts';
import type { Asset } from './assets.ts';

// own copy (not from assets.ts): this file is also used in the window, where node modules are not available
const isPurged = (a: { meta: string }): boolean => { try { return !!(JSON.parse(a.meta || '{}') as { purged?: boolean }).purged; } catch { return false; } };

export interface HAsset {
  id: string; kind: string; bytes: number; created: number; purged: boolean;
  /** name, folder, tags given by the user (any of them says "the user cared about this") */
  named?: boolean; folder?: string; group?: string; onCanvas?: boolean; trashed?: boolean;
}
export interface HJob {
  id: string; kind: string; op?: string; profileId?: string | null; prompt?: string; created: number; status: string;
  inputs: string[]; outputs: string[];
}
/** Something that needs a file right now: a film, a running job, an open form... `hard` = can never be cleared. */
export interface Hold { assetId: string; why: string; hard?: boolean }
export type HLabel = 'used' | 'busy' | 'needed' | 'kept' | 'recent' | 'likely' | 'leftover' | 'helper' | 'own';
export interface HAssetState {
  id: string; label: HLabel; reasons: string[]; bytes: number; kind: string; created: number;
  /** the node it came out of */
  node: string;
  /** newest of its generation (same model, prompt and inputs) */
  latest: boolean;
  /** how many files were made from it, any depth */
  children: number;
  /** default for the cleanup: true = ticked to clear */
  pre: boolean;
  /** cannot be cleared at all: on a film's timeline, or a waiting or running job needs it */
  locked: boolean;
  /** what an archive needs: a file on a film's timeline, or a picture one of those was made from directly */
  film?: 'clip' | 'source';
}
export interface HNode {
  id: string; kind: 'gen' | 'edit' | 'helper' | 'import' | 'sketch'; title: string; profileId?: string | null; prompt?: string;
  time: number; outputs: string[]; inputs: string[];
  /** row in the flow chart (chains first by start time) and column (order in time) */
  row: number; col: number; chain: number;
  /** generation key: nodes with the same recipe apart from the seed share it */
  gen: string;
  /** stacks: the jobs in it and the time of the last one */
  jobs?: string[]; end?: number;
}
export interface History {
  nodes: HNode[]; assets: Record<string, HAssetState>;
  /** asset -> node that took it in */
  links: { from: string; to: string; asset: string }[];
  rows: number; cols: number; chains: { id: number; start: number; end: number; rows: [number, number] }[];
}

/** Edits the app makes by itself and can make again: never worth keeping on their own. */
export const HELPER_OPS = new Set(['seamMatch', 'joinTrim', 'joinSmooth', 'joinTrim2', 'areaCrop', 'cut']);
const HELPER_KINDS = new Set(['guide', 'extract']);
export const RECENT_MS = 24 * 3600 * 1000;

const isHelper = (j: HJob) => HELPER_KINDS.has(j.kind) || (j.kind === 'edit' && !!j.op && HELPER_OPS.has(j.op));

/**
 * Work out the history.
 * `keep` / `clear`: the user's own decisions made in the history window (they win over the guesses, not over holds).
 */
export function buildHistory(assets: HAsset[], jobs: HJob[], holds: Hold[], keep: Set<string> = new Set(), now = Date.now()): History {
  const A = new Map(assets.map((a) => [a.id, a]));
  const done = jobs.filter((j) => j.status === 'done' && j.outputs.length).sort((a, b) => a.created - b.created);
  const madeBy = new Map<string, HJob>();
  for (const j of done) for (const o of j.outputs) if (!madeBy.has(o)) madeBy.set(o, j);
  const usedBy = new Map<string, string[]>();   // asset -> assets made from it (direct)
  for (const j of done) for (const i of j.inputs) for (const o of j.outputs) if (i !== o) (usedBy.get(i) ?? usedBy.set(i, []).get(i)!).push(o);

  // nodes: one per job with outputs, plus imports (files no job made)
  const nodes: HNode[] = [];
  const nodeOf = new Map<string, HNode>();
  for (const j of done) {
    const outs = j.outputs.filter((o) => A.has(o) && !nodeOf.has(o)); if (!outs.length) continue;
    const kind: HNode['kind'] = j.kind === 'sketch' ? 'sketch' : isHelper(j) ? 'helper' : j.kind === 'edit' || j.kind === 'extract' ? 'edit' : 'gen';
    const n: HNode = { id: j.id, kind, title: titleOf(j), profileId: j.profileId, prompt: j.prompt, time: j.created, outputs: outs, inputs: [...new Set(j.inputs)], row: 0, col: 0, chain: 0, gen: genKey(j) };
    nodes.push(n); for (const o of outs) nodeOf.set(o, n);
  }
  for (const a of assets) if (!nodeOf.has(a.id)) {
    const n: HNode = { id: 'import:' + a.id, kind: 'import', title: 'Imported', time: a.created, outputs: [a.id], inputs: [], row: 0, col: 0, chain: 0, gen: 'import:' + a.id };
    nodes.push(n); nodeOf.set(a.id, n);
  }
  nodes.sort((a, b) => a.time - b.time || a.id.localeCompare(b.id));

  // what must stay: held files and everything they were made from
  const holdOf = new Map<string, Hold[]>();
  for (const h of holds) (holdOf.get(h.assetId) ?? holdOf.set(h.assetId, []).get(h.assetId)!).push(h);
  const needFor = new Map<string, string>();   // asset -> a kept asset it is needed for
  const walkUp = (root: string) => {
    const stack = [root];
    while (stack.length) {
      const cur = stack.pop()!; const j = madeBy.get(cur); if (!j) continue;
      for (const i of j.inputs) if (i !== cur && !needFor.has(i)) { needFor.set(i, root); stack.push(i); }
    }
  };
  for (const id of holdOf.keys()) walkUp(id);
  for (const id of keep) walkUp(id);

  // generations: newest file of each recipe
  const genLatest = new Map<string, number>();
  for (const n of nodes) genLatest.set(n.gen, Math.max(genLatest.get(n.gen) ?? 0, n.time));
  const kids = (id: string) => { const seen = new Set<string>(); const st = [...(usedBy.get(id) ?? [])]; while (st.length) { const c = st.pop()!; if (seen.has(c)) continue; seen.add(c); st.push(...(usedBy.get(c) ?? [])); } return seen.size; };

  const out: Record<string, HAssetState> = {};
  for (const a of assets) {
    if (a.purged) continue;
    const n = nodeOf.get(a.id)!; const hs = holdOf.get(a.id) ?? [];
    const latest = genLatest.get(n.gen) === n.time, children = kids(a.id);
    const reasons: string[] = [];
    let label: HLabel;
    if (hs.some((h) => h.hard)) { label = hs.some((h) => /^Film|timeline/i.test(h.why)) ? 'used' : 'busy'; reasons.push(...hs.map((h) => h.why)); }
    else if (hs.length) { label = 'busy'; reasons.push(...hs.map((h) => h.why)); }
    else if (keep.has(a.id)) { label = 'kept'; reasons.push('You chose to keep it'); }
    else if (needFor.has(a.id)) { label = 'needed'; reasons.push(`Something you keep was made from it`); }
    else if (now - a.created < RECENT_MS) { label = 'recent'; reasons.push('Made in the last 24 hours'); }
    else if (n.kind === 'helper') { label = 'helper'; reasons.push('A working copy the app makes again when needed'); }
    else if (n.kind === 'import' || n.kind === 'sketch') { label = 'own'; reasons.push(n.kind === 'import' ? 'Your own file: it cannot be made again' : 'Your sketch: it cannot be made again'); }
    else if (a.trashed) { label = 'leftover'; reasons.push('You deleted it from the Library (it is in the Trash)'); }
    else {
      // the guess for projects without films: signs that this was the one worth keeping
      const signs: string[] = [];
      if (children > 0) signs.push(`${children} ${children === 1 ? 'file was' : 'files were'} made from it`);
      if (latest && (genLatest.size > 0) && sameGen(nodes, n.gen) > 1) signs.push('the newest of its generation');
      if (a.named) signs.push('you named or tagged it');
      if (a.folder) signs.push(`filed in "${a.folder}"`);
      if (a.group) signs.push(`in the canvas group "${a.group}"`);
      // folders and groups are weak signs: people file everything of a film there, tries included
      const score = (children > 0 ? 2 : 0) + (signs.includes('the newest of its generation') ? 1 : 0) + (a.named ? 2 : 0) + (a.folder ? 0.5 : 0) + (a.group ? 0.5 : 0);
      if (score >= 2) { label = 'likely'; reasons.push('Probably used: ' + signs.join(', ')); }
      else { label = 'leftover'; reasons.push(signs.length ? 'Not used anywhere (' + signs.join(', ') + ')' : 'Not used anywhere'); }
    }
    const locked = hs.some((h) => h.hard);
    out[a.id] = { id: a.id, label, reasons, bytes: a.bytes, kind: a.kind, created: a.created, node: n.id, latest, children, pre: label === 'leftover' || label === 'helper', locked };
  }

  // archive: the pictures behind each file on a timeline. Edits (trim, upscale, join copies) are looked through to the
  // generation they started from; the search stops at the first picture, and at held frames (their clip speaks for itself).
  for (const s of Object.values(out)) if (s.label === 'used') s.film = 'clip';
  const looked = new Set<string>(), st = Object.values(out).filter((s) => s.film).map((s) => s.id);
  while (st.length) {
    const cur = st.pop()!; if (looked.has(cur)) continue; looked.add(cur);
    const j = madeBy.get(cur); if (!j || HELPER_KINDS.has(j.kind)) continue;
    for (const i of j.inputs) { if (A.get(i)?.kind === 'image') { if (out[i]) out[i].film ??= 'source'; } else if (j.kind === 'edit') st.push(i); }
  }

  // flow chart. A generation burst (same recipe, minutes apart: a batch, or tries in a row) is one stack node.
  const view: HNode[] = []; const viewOf = new Map<string, HNode>(); const lastOfGen = new Map<string, HNode>();
  for (const n of nodes) {
    const prev = lastOfGen.get(n.gen);
    if (prev && n.kind !== 'import' && n.time - (prev.end ?? prev.time) <= STACK_GAP_MS) {
      prev.outputs.push(...n.outputs); prev.jobs!.push(n.id); prev.end = n.time;
      for (const o of n.outputs) viewOf.set(o, prev);
      continue;
    }
    const v: HNode = { ...n, outputs: [...n.outputs], jobs: [n.id], end: n.time };
    view.push(v); lastOfGen.set(n.gen, v); for (const o of n.outputs) viewOf.set(o, v);
  }
  for (const s of Object.values(out)) s.node = viewOf.get(s.id)?.id ?? s.node;
  const links: History['links'] = []; const seenL = new Set<string>();
  for (const n of view) for (const i of n.inputs) { const src = viewOf.get(i); const k = `${src?.id}>${n.id}>${i}`; if (src && src !== n && !seenL.has(k)) { seenL.add(k); links.push({ from: src.id, to: n.id, asset: i }); } }
  // chains = nodes connected by what was made from what
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(x, r); return r; };
  for (const n of view) parent.set(n.id, n.id);
  for (const l of links) { const ra = find(l.from), rb = find(l.to); if (ra !== rb) parent.set(rb, ra); }
  // columns: order in time across the whole project
  view.forEach((n, i) => { n.col = i; });
  const byId = new Map(view.map((n) => [n.id, n]));
  const chainNodes = new Map<string, HNode[]>();
  for (const n of view) { const r = find(n.id); (chainNodes.get(r) ?? chainNodes.set(r, []).get(r)!).push(n); }
  const chainList = [...chainNodes.values()].sort((a, b) => a[0]!.time - b[0]!.time);
  const live = new Set(links.map((l) => l.from));   // nodes something was made from
  const parentNode = (n: HNode) => { let best: HNode | undefined; for (const l of links) if (l.to === n.id) { const s = byId.get(l.from)!; if (!best || s.time > best.time) best = s; } return best; };
  // rows inside a chain: a continuation stays in its parent's row, a branch takes a row whose line has ended, else a new one
  const occupied: [number, number][][] = [];   // row -> col spans in use
  const free = (r: number, a: number, b: number) => !(occupied[r] ?? []).some(([x, y]) => a <= y + 1 && b >= x - 1);
  const chains: History['chains'] = [];
  chainList.forEach((list, ci) => {
    const local = new Map<string, number>(); const rowEnd: number[] = [], rowLast: string[] = []; const taken = new Set<string>();
    for (const n of list) {
      n.chain = ci;
      const p = parentNode(n); let r: number | undefined;
      if (p && !taken.has(p.id)) { r = local.get(p.id)!; taken.add(p.id); }
      if (r === undefined) { r = 0; while (rowEnd[r] !== undefined && (live.has(rowLast[r]!) || rowEnd[r]! >= n.col)) r++; }
      local.set(n.id, r); rowEnd[r] = n.col; rowLast[r] = n.id;
    }
    // the whole chain goes at the first row offset where it overlaps nothing (chains that do not overlap in time share rows)
    const spans: [number, number][] = []; for (const n of list) { const r = local.get(n.id)!; const sp = spans[r]; spans[r] = sp ? [Math.min(sp[0], n.col), Math.max(sp[1], n.col)] : [n.col, n.col]; }
    let off = 0; while (!spans.every((sp, r) => !sp || free(off + r, sp[0], sp[1]))) off++;
    spans.forEach((sp, r) => { if (sp) (occupied[off + r] ??= []).push(sp); });
    for (const n of list) n.row = off + local.get(n.id)!;
    chains.push({ id: ci, start: list[0]!.time, end: list[list.length - 1]!.end ?? list[list.length - 1]!.time, rows: [off, off + spans.length - 1] });
  });
  return { nodes: view, assets: out, links, rows: occupied.length, cols: view.length, chains };
}

/** Results of one recipe closer than this in time are one stack in the flow chart. */
const STACK_GAP_MS = 30 * 60 * 1000;
const sameGen = (nodes: HNode[], gen: string) => nodes.reduce((k, n) => k + (n.gen === gen ? 1 : 0), 0);
function genKey(j: HJob): string { return [j.kind, j.op ?? '', j.profileId ?? '', (j.prompt ?? '').trim().toLowerCase(), [...j.inputs].sort().join(',')].join('|'); }
function titleOf(j: HJob): string {
  if (j.kind === 'sketch') return 'Sketch';
  if (j.kind === 'guide') return 'Held frames';
  if (j.kind === 'extract') return 'Frame from a clip';
  if (j.kind === 'edit') return OP_TITLES[j.op ?? ''] ?? 'Edit';
  return j.profileId ?? j.kind;
}
const OP_TITLES: Record<string, string> = {
  resize: 'Resize', crop: 'Crop', trim: 'Trim', upscale: 'Upscale', speed: 'Speed', removeBackground: 'Remove background', seamMatchManual: 'Match start',
  smoothFlash: 'Smooth flash', lookMatch: 'Match colour', cut: 'Cut from timeline', editPicture: 'Picture edit', areaCrop: 'Edit part',
  seamMatch: 'Join copy', joinTrim: 'Join copy', joinSmooth: 'Join copy', joinTrim2: 'Join copy',
};

/**
 * What clearing these files would touch: files that stay locked (cannot go), and kept files that were made from one of them
 * (allowed, but the user should know the recipe of that kept file then points at a cleared file).
 * `stay`: files the user picked to keep, so they count even when nothing else uses them.
 */
export function clearRisk(h: History, ids: string[], stay: Set<string> = new Set()): { blocked: { id: string; why: string }[]; warn: { id: string; feeds: string[] }[] } {
  const blocked: { id: string; why: string }[] = [], warn: { id: string; feeds: string[] }[] = [];
  const nodeById = new Map(h.nodes.map((n) => [n.id, n]));
  const consumers = new Map<string, string[]>();   // asset -> output assets of nodes that took it
  for (const l of h.links) { const to = nodeById.get(l.to); if (to) (consumers.get(l.asset) ?? consumers.set(l.asset, []).get(l.asset)!).push(...to.outputs); }
  const clearing = new Set(ids);
  for (const id of ids) {
    const s = h.assets[id]; if (!s) continue;
    if (s.locked) { blocked.push({ id, why: s.reasons[0] ?? 'In use' }); continue; }
    if (s.label === 'helper') continue;   // a working copy: the app makes it again when a recipe needs it
    // kept files made from it, any depth, stopping at files that are cleared too
    const feeds = new Set<string>(); const st = [...(consumers.get(id) ?? [])];
    while (st.length) { const c = st.pop()!; if (feeds.has(c)) continue; const cs = h.assets[c]; if (!cs) continue; if (!clearing.has(c)) { if (stay.has(c) || (cs.label !== 'leftover' && cs.label !== 'helper')) feeds.add(c); } st.push(...(consumers.get(c) ?? [])); }
    if (feeds.size) warn.push({ id, feeds: [...feeds] });
  }
  return { blocked, warn };
}

/** Everything a file was made from and everything made from it (for the highlight in the flow chart). */
export function relatives(h: History, id: string): { up: Set<string>; down: Set<string> } {
  const nodeById = new Map(h.nodes.map((n) => [n.id, n]));
  const madeIn = new Map<string, HNode>(); for (const n of h.nodes) for (const o of n.outputs) madeIn.set(o, n);
  const consumers = new Map<string, HNode[]>(); for (const l of h.links) { const to = nodeById.get(l.to); if (to) (consumers.get(l.asset) ?? consumers.set(l.asset, []).get(l.asset)!).push(to); }
  const up = new Set<string>(), down = new Set<string>();
  const su = [id]; while (su.length) { const c = su.pop()!; for (const i of madeIn.get(c)?.inputs ?? []) if (!up.has(i) && i !== id) { up.add(i); su.push(i); } }
  const sd = [id]; while (sd.length) { const c = sd.pop()!; for (const n of consumers.get(c) ?? []) for (const o of n.outputs) if (!down.has(o) && o !== id) { down.add(o); sd.push(o); } }
  return { up, down };
}

/** Facts from the project database in three queries (the per-job lookups are far too slow for big projects). */
export function historyFacts(db: Db): { assets: Omit<HAsset, 'named' | 'folder' | 'group' | 'onCanvas' | 'trashed'>[]; jobs: HJob[] } {
  const assets = db.all<Asset>('SELECT * FROM assets').map((a) => ({ id: a.id, kind: a.kind, bytes: a.bytes, created: Date.parse(a.created_at), purged: isPurged(a) }));
  const ins = new Map<string, string[]>(), outs = new Map<string, string[]>();
  for (const r of db.all<{ job_id: string; asset_id: string }>('SELECT job_id, asset_id FROM job_inputs ORDER BY job_id, role, idx')) (ins.get(r.job_id) ?? ins.set(r.job_id, []).get(r.job_id)!).push(r.asset_id);
  for (const r of db.all<{ job_id: string; asset_id: string }>('SELECT job_id, asset_id FROM job_outputs ORDER BY job_id, role, idx')) (outs.get(r.job_id) ?? outs.set(r.job_id, []).get(r.job_id)!).push(r.asset_id);
  const jobs = db.all<{ id: string; kind: string; profile_id: string | null; params: string; status: string; created_at: string }>('SELECT id, kind, profile_id, params, status, created_at FROM jobs ORDER BY created_at, rowid').map((j) => {
    let p: Record<string, unknown> = {}; try { p = JSON.parse(j.params) as Record<string, unknown>; } catch { /* keep empty */ }
    const pk = typeof p.prompt === 'string' ? 'prompt' : Object.keys(p).find((k) => !k.startsWith('__') && /prompt|positive|text/i.test(k) && typeof p[k] === 'string');
    const prompt = pk ? (p[pk] as string) : undefined;
    return { id: j.id, kind: j.kind, op: typeof p.op === 'string' ? p.op : undefined, profileId: j.profile_id, prompt, created: Date.parse(j.created_at), status: j.status, inputs: ins.get(j.id) ?? [], outputs: outs.get(j.id) ?? [] };
  });
  return { assets, jobs };
}
