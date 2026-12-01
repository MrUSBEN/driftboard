/* Where things sit on the canvas. Pure: used by the main process when a result lands and by the canvas for Arrange.
   Every result has one main parent (the picture that was edited, the clip that was continued): it sits beside that one. Pictures many results
   only refer to stay in a column of their own, so they do not tie unrelated work together. Many children make a block, not a long column. */

export interface LayoutJob { id: string; kind: string; profile_id?: string | null; params: string; origin?: string | null; created_at: string; inputs: { assetId: string; role: string; idx?: number }[]; outputs: { assetId: string }[] }
export interface LayoutInfo {
  /** result asset -> the one asset it sits beside */
  parent: Map<string, string>;
  /** asset -> results that refer to it without sitting beside it */
  refUses: Map<string, string[]>;
  /** asset -> what made it, the same for results of one batch or one prompt */
  batch: Map<string, string>;
  /** asset -> when it was made (ms) */
  made: Map<string, number>;
}

const FROM_CLIP = ['clip', 'source', 'guide_start', 'first_frame'];
const time = (s: string) => { const t = Date.parse(/Z|[+-]\d\d:?\d\d$/.test(s) ? s : s.replace(' ', 'T') + 'Z'); return Number.isFinite(t) ? t : 0; };

/** Read the family tree out of the jobs. `assetOf` = the asset of a board item (a job's origin). */
export function layoutInfo(jobs: LayoutJob[], assetOf: (itemId: string) => string | undefined): LayoutInfo {
  const info: LayoutInfo = { parent: new Map(), refUses: new Map(), batch: new Map(), made: new Map() };
  // held frames are cut into a file of their own that is not on the canvas: the clip they came from counts
  const cutFrom = new Map<string, string>();
  for (const j of jobs) if (j.kind === 'guide' && j.inputs[0]) for (const o of j.outputs) cutFrom.set(o.assetId, j.inputs[0].assetId);
  const real = (id: string) => cutFrom.get(id) ?? id;
  const used = new Map<string, number>();
  for (const j of jobs) for (const id of new Set(j.inputs.map((i) => real(i.assetId)))) used.set(id, (used.get(id) ?? 0) + 1);
  for (const j of [...jobs].sort((a, b) => (a.created_at < b.created_at ? -1 : 1))) {
    if (j.kind === 'guide' || !j.outputs.length) continue;
    const ins = [...j.inputs].sort((a, b) => (a.idx ?? 0) - (b.idx ?? 0)).map((i) => ({ ...i, assetId: real(i.assetId) }));
    let main: string | undefined;
    for (const role of FROM_CLIP) { main = ins.find((i) => i.role === role)?.assetId; if (main) break; }
    if (!main && ins.length) {
      const from = j.origin ? assetOf(j.origin) : undefined;
      const first = ins.find((i) => i.role === 'images')?.assetId;   // an edit: Picture 1 is the picture being edited
      const least = [...new Set(ins.map((i) => i.assetId))].sort((a, b) => (used.get(a) ?? 0) - (used.get(b) ?? 0))[0];
      main = first ?? (from && ins.some((i) => i.assetId === from) && (used.get(from) ?? 0) <= Math.max(5, (used.get(least!) ?? 0) * 2) ? from : least);
    }
    let key = j.id;
    try { const p = JSON.parse(j.params) as Record<string, unknown>; if (typeof p.prompt === 'string') key = (j.profile_id ?? '') + '|' + p.prompt; else if (p.op) key = 'op|' + String(p.op) + '|' + (main ?? ''); } catch { /* the job itself */ }
    for (const o of j.outputs) {
      if (info.made.has(o.assetId)) continue;
      info.made.set(o.assetId, time(j.created_at)); info.batch.set(o.assetId, key);
      if (main && main !== o.assetId) info.parent.set(o.assetId, main);
      for (const id of new Set(ins.map((i) => i.assetId))) if (id !== main && id !== o.assetId) (info.refUses.get(id) ?? info.refUses.set(id, []).get(id)!).push(o.assetId);
    }
  }
  // never a circle (an old picture imported again as its own source)
  for (const id of info.parent.keys()) { const seen = new Set([id]); let cur: string | undefined = info.parent.get(id); while (cur) { if (seen.has(cur)) { info.parent.delete(id); break; } seen.add(cur); cur = info.parent.get(cur); } }
  return info;
}

export interface LNode { id: string; asset: string; x: number; y: number; w: number; h: number; kind?: string }
export interface LMove { id: string; x: number; y: number }
interface Block { w: number; h: number; put: (x: number, y: number) => void }

const GX = 24, GY = 24, COL = 64, FAM = 110;
/** Columns of a block of n things: a little wider than high, at most 6. */
export const blockCols = (n: number) => (n <= 2 ? 1 : Math.min(6, Math.ceil(Math.sqrt(n * 1.25))));
/** The same for a block beside its parent, or a loose cluster (wider). */
const looseCols = (n: number) => Math.min(8, Math.max(1, Math.ceil(Math.sqrt(n * 2))));

function grid(list: LNode[], cols: number, out: Map<string, { x: number; y: number }>): Block {
  const cw = Math.max(...list.map((n) => n.w)), ch = Math.max(...list.map((n) => n.h)), rows = Math.ceil(list.length / cols);
  return { w: cols * cw + (cols - 1) * GX, h: rows * ch + (rows - 1) * GY, put: (x, y) => list.forEach((n, i) => out.set(n.id, { x: x + (i % cols) * (cw + GX), y: y + Math.floor(i / cols) * (ch + GY) })) };
}
/** Pack blocks in rows no wider than `width`, top aligned, in the given order. */
function shelves(list: Block[], width: number, gapX: number, gapY: number): Block {
  const spots: { b: Block; x: number; y: number }[] = [];
  let x = 0, y = 0, row = 0, W = 0;
  for (const b of list) {
    if (x > 0 && x + b.w > width) { x = 0; y += row + gapY; row = 0; }
    spots.push({ b, x, y }); x += b.w + gapX; row = Math.max(row, b.h); W = Math.max(W, x - gapX);
  }
  return { w: W, h: y + row, put: (px, py) => spots.forEach((s) => s.b.put(px + s.x, py + s.y)) };
}
const aim = (list: Block[], wide: number) => Math.max(...list.map((b) => b.w), Math.sqrt(list.reduce((n, b) => n + (b.w + GX) * (b.h + GY), 0)) * wide);

/** Lay out boxes by where each one came from. Families are trees of main parents, packed in tidy rows; loose boxes are grouped by kind, batch and time. */
export function arrangeFamilies(nodes: LNode[], info: LayoutInfo): LMove[] {
  if (!nodes.length) return [];
  const byAsset = new Map(nodes.map((n) => [n.asset, n])), out = new Map<string, { x: number; y: number }>();
  const made = (n: LNode) => info.made.get(n.asset) ?? 0;
  const parentOf = (n: LNode): LNode | undefined => { let a = info.parent.get(n.asset); for (let i = 0; a && i < 40; i++) { const p = byAsset.get(a); if (p && p !== n) return p; a = info.parent.get(a); } return undefined; };   // a parent that is not here: the next one up
  const kids = new Map<string, LNode[]>();
  for (const n of nodes) { const p = parentOf(n); if (p) (kids.get(p.id) ?? kids.set(p.id, []).get(p.id)!).push(n); }
  for (const l of kids.values()) l.sort((a, b) => made(a) - made(b) || a.y - b.y);
  const rootOf = (n: LNode) => { let c = n; for (let p = parentOf(c); p; p = parentOf(c)) c = p; return c; };
  // a picture that is only referred to (no family of its own): it goes in the reference column of the family that uses it most
  const refOf = new Map<string, LNode[]>(), isRef = new Set<string>();
  for (const n of nodes) {
    if (parentOf(n) || kids.has(n.id)) continue;
    const count = new Map<string, number>();
    for (const u of info.refUses.get(n.asset) ?? []) { const x = byAsset.get(u); if (x) { const r = rootOf(x).id; count.set(r, (count.get(r) ?? 0) + 1); } }
    const best = [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
    if (best && best !== n.id) { isRef.add(n.id); (refOf.get(best) ?? refOf.set(best, []).get(best)!).push(n); }
  }
  const tree = (n: LNode): Block => {
    const list = kids.get(n.id) ?? [];
    const leaves = list.filter((k) => !kids.has(k.id)), branches = list.filter((k) => kids.has(k.id));
    // results of one prompt stay together; small groups share one block
    const groups = new Map<string, LNode[]>(); for (const l of leaves) { const k = info.batch.get(l.asset) ?? l.id; (groups.get(k) ?? groups.set(k, []).get(k)!).push(l); }
    const big = [...groups.values()].filter((g) => g.length >= 4), small = [...groups.values()].filter((g) => g.length < 4).flat();
    const blocks: Block[] = [...big, ...(small.length ? [small] : [])].map((g) => grid(g, blockCols(g.length), out));
    blocks.push(...branches.map(tree));
    const right = blocks.length ? shelves(blocks, aim(blocks, 1.5), COL, GY * 2) : { w: 0, h: 0, put: () => {} };
    return { w: n.w + (blocks.length ? COL + right.w : 0), h: Math.max(n.h, right.h), put: (x, y) => { out.set(n.id, { x, y }); right.put(x + n.w + COL, y); } };
  };
  const roots = nodes.filter((n) => !parentOf(n) && !isRef.has(n.id)), families = roots.filter((n) => kids.has(n.id) || refOf.has(n.id)), loose = roots.filter((n) => !kids.has(n.id) && !refOf.has(n.id));
  const first = (n: LNode): number => Math.min(made(n) || Infinity, ...(kids.get(n.id) ?? []).map(first));
  families.sort((a, b) => first(a) - first(b));
  const blocks: Block[] = families.map((n) => {
    const t = tree(n), refs = refOf.get(n.id);
    if (!refs?.length) return t;
    const col = grid(refs.sort((a, b) => (info.refUses.get(b.asset)?.length ?? 0) - (info.refUses.get(a.asset)?.length ?? 0)), refs.length > 4 ? 2 : 1, out);
    return { w: col.w + COL + t.w, h: Math.max(col.h, t.h), put: (x, y) => { col.put(x, y); t.put(x + col.w + COL, y); } };
  });
  blocks.push(...looseGroups(loose, info).map((g) => grid(g, looseCols(g.length), out)));
  const x0 = Math.min(...nodes.map((n) => n.x)), y0 = Math.min(...nodes.map((n) => n.y));
  shelves(blocks, aim(blocks, 1.6), FAM, FAM).put(x0, y0);
  return nodes.map((n) => ({ id: n.id, x: Math.round(out.get(n.id)!.x), y: Math.round(out.get(n.id)!.y) }));
}

const GAP_MS = 45 * 60_000;
/** Loose things: by kind, then in order of time, split where a long pause lies between them unless they are of one batch. */
export function looseGroups(list: LNode[], info: LayoutInfo): LNode[][] {
  const out: LNode[][] = [];
  const kinds = new Map<string, LNode[]>(); for (const n of list) (kinds.get(n.kind ?? '') ?? kinds.set(n.kind ?? '', []).get(n.kind ?? '')!).push(n);
  for (const l of kinds.values()) {
    const t = (n: LNode) => info.made.get(n.asset) ?? 0;
    // one batch stays together, at the time of its first result
    const batches = new Map<string, LNode[]>(); for (const n of [...l].sort((a, b) => t(a) - t(b))) { const k = info.batch.get(n.asset) ?? n.id; (batches.get(k) ?? batches.set(k, []).get(k)!).push(n); }
    let cur: LNode[] = [], last = -Infinity;
    for (const b of batches.values()) { if (cur.length && t(b[0]!) - last > GAP_MS) { out.push(cur); cur = []; } cur.push(...b); last = Math.max(last, ...b.map(t)); }
    if (cur.length) out.push(cur);
  }
  return out;
}

export interface Rect { x: number; y: number; w: number; h: number }
const hits = (a: Rect, b: Rect, g: number) => a.x < b.x + b.w + g && a.x + a.w + g > b.x && a.y < b.y + b.h + g && a.y + a.h + g > b.y;

export interface SpotItem extends Rect { id: string; asset?: string; kind?: string }
export interface Spot { x: number; y: number; /** boxes of the same family moved out of the way */ push?: LMove[] }
/**
 * A place for new results of `parent` (an item on the board): the next free cells of the block beside it. When the family's own boxes are in the way they
 * move down, if that covers nothing else; otherwise the nearest free place near the parent. `taken` = everything on the board (groups left out).
 */
export function spotsBeside(parent: SpotItem, count: number, taken: SpotItem[], info: LayoutInfo, size = { w: 180, h: 130 }): { spots: { x: number; y: number }[]; push: LMove[] } {
  const { w, h } = size, x0 = parent.x + parent.w + COL, y0 = parent.y;
  const kids = taken.filter((t) => t.asset && parent.asset && info.parent.get(t.asset) === parent.asset);
  const cols = Math.max(blockCols(kids.length + count), 1);
  const cell = (c: number, r: number): Rect => ({ x: x0 + c * (w + GX), y: y0 + r * (h + GY), w, h });
  const free = (r: Rect, list: SpotItem[], done: Rect[]) => !list.some((t) => hits(r, t, 12)) && !done.some((t) => hits(r, t, 8));
  const spots: Rect[] = [];
  const rows = Math.ceil((kids.length + count) / cols) + 3;
  for (let r = 0; r < rows && spots.length < count; r++) for (let c = 0; c < cols && spots.length < count; c++) { const k = cell(c, r); if (free(k, taken, spots)) spots.push(k); }
  if (spots.length === count) return { spots, push: [] };
  // the family's own boxes are in the way: move those below down
  const famOf = (a?: string) => { let c = a; for (let i = 0; c && i < 60; i++) { const p = info.parent.get(c); if (!p) return c; c = p; } return c; };
  const fam = famOf(parent.asset);
  const mine = (t: SpotItem) => !!fam && t.id !== parent.id && famOf(t.asset) === fam;
  const bottom = Math.max(y0, ...kids.filter((k) => k.x < x0 + cols * (w + GX) && k.x >= x0 - 10).map((k) => k.y + k.h + GY));
  const need = Math.ceil(count / cols) * (h + GY), zone: Rect = { x: x0, y: bottom, w: cols * (w + GX), h: need };
  const blockers = taken.filter((t) => hits(zone, t, 6));
  if (blockers.length && blockers.every(mine)) {
    const move = taken.filter((t) => mine(t) && t.y + t.h > bottom && t.x + t.w > x0 - 10);
    const dy = need + (bottom - Math.min(...blockers.map((b) => b.y)));
    const still = taken.filter((t) => !move.includes(t));
    if (dy > 0 && !move.some((m) => still.some((s) => hits({ ...m, y: m.y + dy }, s, 6)))) {
      const done: Rect[] = [];
      for (let i = 0; i < count; i++) done.push({ x: x0 + (i % cols) * (w + GX), y: bottom + Math.floor(i / cols) * (h + GY), w, h });
      return { spots: done, push: move.map((m) => ({ id: m.id, x: m.x, y: m.y + dy })) };
    }
  }
  return { spots: nearestFree(x0, y0, count, taken, size), push: [] };
}

/** Free places as near as possible to a point (looking right and down first). */
export function nearestFree(x: number, y: number, count: number, taken: Rect[], size = { w: 180, h: 130 }): { x: number; y: number }[] {
  const done: Rect[] = [], { w, h } = size;
  for (let n = 0; n < count; n++) {
    let best: Rect | null = null;
    for (let r = 0; r < 60 && !best; r++) {
      let bestD = Infinity;
      for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) !== r) continue;
        const k = { x: x + i * (w + GX), y: y + j * (h + GY), w, h };
        if (taken.some((t) => hits(k, t, 12)) || done.some((t) => hits(k, t, 8))) continue;
        const d = i * i * (i < 0 ? 6 : 1) + j * j * (j < 0 ? 4 : 1);
        if (d < bestD) { bestD = d; best = k; }
      }
    }
    done.push(best ?? { x, y: Math.max(y, ...taken.map((t) => t.y + t.h)) + GY, w, h });
  }
  return done.map((r) => ({ x: r.x, y: r.y }));
}

/** A place for a thing without relations: in the cluster of its kind and time (same batch first), else a new cluster under everything. */
export function looseSpot(asset: string, kind: string, when: number, taken: SpotItem[], info: LayoutInfo, size = { w: 180, h: 130 }): { x: number; y: number } {
  const related = new Set([...info.parent.keys(), ...info.parent.values()]);
  const mates = taken.filter((t) => t.asset && t.asset !== asset && t.kind === kind && !related.has(t.asset) && info.made.has(t.asset));
  const batch = info.batch.get(asset), at = (t: SpotItem) => info.made.get(t.asset!) ?? 0;
  const same = batch ? mates.filter((t) => info.batch.get(t.asset!) === batch) : [];
  const group = same.length ? same : mates.filter((t) => Math.abs(at(t) - when) < GAP_MS);
  if (group.length) {
    const a = group.reduce((m, t) => (at(t) > at(m) ? t : m));   // go on beside the newest one, in rows
    const left = Math.min(...group.map((t) => t.x));
    const row = group.filter((t) => Math.abs(t.y - a.y) < size.h / 2).length;
    const p = row >= looseCols(group.length + 1) ? { x: left, y: a.y + size.h + GY } : { x: a.x + size.w + GX, y: a.y };
    return nearestFree(p.x, p.y, 1, taken, size)[0]!;
  }
  if (!taken.length) return { x: 0, y: 0 };
  return nearestFree(Math.min(...taken.map((t) => t.x)), Math.max(...taken.map((t) => t.y + t.h)) + FAM, 1, taken, size)[0]!;
}
