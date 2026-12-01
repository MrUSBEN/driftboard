import { randomUUID } from 'node:crypto';
import type { Db } from './db.ts';
import type { DocStore } from './docs.ts';
import type { StoryStore } from './story.ts';
import { layoutInfo, looseSpot, spotsBeside, type LayoutInfo, type LayoutJob, type SpotItem } from './layout.ts';

export type BoardKind = 'asset' | 'note' | 'group';
export interface BoardItem {
  id: string; kind: BoardKind; x: number; y: number; w?: number; h?: number;
  /** asset items: the asset id. group items made by Arrange: the scene id (or 'unsorted') */
  ref?: string;
  /** note items: the text. group items: the title. */
  text?: string;
  /** group items: folded to just the title bar; the items inside are hidden (w/h keep the open size) */
  collapsed?: boolean;
  /** collapsed groups: the items folded away inside it (fixed when it was folded, so the empty space it left is free again) */
  members?: string[];
  /** collapsed groups: the width of the folded bar (w/h keep the open size) */
  cw?: number;
}
export interface BoardEdge { id: string; from: string; to: string; /** gen input slot (handle id) */ slot?: string; /** creation order; decides Picture 1, 2, ... */ order: number }
export interface LineageEdge { from: string; to: string; jobId: string }

const ITEM = 'board_item', EDGE = 'board_edge', VIEW = 'board_view';
export interface BoardViewPos { id: string; name: string; x: number; y: number; zoom: number }
const uid = () => randomUUID().slice(0, 12);

/** The canvas data. Our own tables, not React Flow's JSON. Lineage edges are derived, never stored. */
export class BoardStore {
  constructor(private docs: DocStore, private db: Db) {}

  items(): BoardItem[] { return this.docs.list<BoardItem>(ITEM).map((r) => r.value); }
  edges(): BoardEdge[] { return this.docs.list<BoardEdge>(EDGE).map((r) => r.value).sort((a, b) => a.order - b.order); }
  item(id: string) { return this.docs.get<BoardItem>(ITEM, id); }

  addItem(it: Omit<BoardItem, 'id'> & { id?: string }, label = 'Add'): BoardItem {
    const item = { ...it, id: it.id ?? uid() } as BoardItem;
    this.docs.set(ITEM, item.id, item, label);
    return item;
  }

  /** Nearest free spot at or below (x, y) where a new asset node does not overlap any existing item (groups do not count: things may sit in them). */
  freeSpot(x: number, y: number): { x: number; y: number } {
    const W = 180, H = 130, G = 20;
    const taken = this.items().filter((i) => i.kind !== 'group').map((i) => ({ x: i.x, y: i.y, w: i.w ?? (i.kind === 'asset' ? 180 : 220), h: i.h ?? (i.kind === 'asset' ? 130 : 120) }));
    const hit = (px: number, py: number) => taken.some((t) => px < t.x + t.w + G && px + W + G > t.x && py < t.y + t.h + G && py + H + G > t.y);
    let py = y;
    for (let i = 0; i < 300 && hit(x, py); i++) py += 30;
    return { x, y: py };
  }

  /** Add an asset to the board unless it is already there (returns the existing item). Without a place (0, 0) it goes where it belongs: beside what it came from, else with its kind. */
  addAsset(assetId: string, x: number, y: number): BoardItem {
    const have = this.items().find((i) => i.kind === 'asset' && i.ref === assetId);
    if (have) return have;
    if (x === 0 && y === 0) return this.placeNew([assetId])[0]!;
    const p = this.freeSpot(x, y);
    return this.addItem({ kind: 'asset', ref: assetId, x: p.x, y: p.y }, 'Add asset');
  }

  /** Who came from what, from the jobs (see layout.ts). */
  family(): LayoutInfo {
    const jobs = this.db.all<LayoutJob>("SELECT id, kind, profile_id, params, origin, created_at FROM jobs WHERE status = 'done' ORDER BY created_at, rowid").map((j) => ({ ...j, inputs: [] as LayoutJob['inputs'], outputs: [] as LayoutJob['outputs'] }));
    const by = new Map(jobs.map((j) => [j.id, j]));
    for (const r of this.db.all<{ job_id: string; asset_id: string; role: string; idx: number }>('SELECT job_id, asset_id, role, idx FROM job_inputs')) by.get(r.job_id)?.inputs.push({ assetId: r.asset_id, role: r.role, idx: r.idx });
    for (const r of this.db.all<{ job_id: string; asset_id: string }>('SELECT job_id, asset_id FROM job_outputs')) by.get(r.job_id)?.outputs.push({ assetId: r.asset_id });
    return layoutInfo(jobs, (id) => { const i = this.item(id); return i?.kind === 'asset' ? i.ref : undefined; });
  }

  /**
   * Put new assets on the board where they belong: beside their main parent (in the block of its results), inside its group when it sits in one,
   * else with loose things of the same kind, batch and time. Only boxes of the same family are ever moved to make room. `nearItem` is used when an asset has no parent here.
   */
  placeNew(assetIds: string[], nearItem?: string): BoardItem[] {
    return this.docs.batch('Add results', () => {
      const info = this.family(), out: BoardItem[] = [];
      // things that belong together (one parent) are placed together
      const todo = new Map<string, string[]>();
      for (const a of assetIds) {
        const items = this.items(), have = items.find((i) => i.kind === 'asset' && i.ref === a); if (have) { out.push(have); continue; }
        let pa = info.parent.get(a), par: BoardItem | undefined;
        for (let i = 0; pa && i < 40; i++) { par = items.find((x) => x.kind === 'asset' && x.ref === pa); if (par) break; pa = info.parent.get(pa); }
        const key = par?.id ?? (nearItem && this.item(nearItem) ? nearItem : '');
        (todo.get(key) ?? todo.set(key, []).get(key)!).push(a);
      }
      for (const [parId, list] of todo) {
        const items = this.items(), dims = (i: BoardItem) => ({ w: i.w ?? (i.kind === 'asset' ? 180 : i.kind === 'group' ? 520 : 220), h: i.h ?? (i.kind === 'asset' ? 130 : i.kind === 'group' ? 360 : 120) });
        const groups = items.filter((i) => i.kind === 'group');
        const folded = groups.filter((g) => g.collapsed), hidden = new Set(folded.flatMap((g) => g.members ?? []));
        const boxOf = (i: BoardItem): SpotItem => (i.kind === 'group' && i.collapsed ? { id: i.id, x: i.x, y: i.y, w: i.cw ?? 220, h: 40 } : { id: i.id, x: i.x, y: i.y, ...dims(i), asset: i.kind === 'asset' ? i.ref : undefined, kind: i.ref ? this.kindOf(i.ref) : undefined });
        const inside = (i: { x: number; y: number }, g: BoardItem) => { const d = dims(g), cx = i.x + 90, cy = i.y + 65; return cx > g.x && cx < g.x + d.w && cy > g.y && cy < g.y + d.h; };
        const par = parId ? this.item(parId) : undefined;
        const holds = par ? folded.find((g) => (g.members ?? []).includes(par.id)) : undefined;   // the parent is folded away: the result goes with it
        const open = par && !holds ? groups.filter((g) => !g.collapsed && inside(par, g)).sort((a, b) => dims(a).w * dims(a).h - dims(b).w * dims(b).h)[0] : undefined;
        const loose = items.filter((i) => i.kind !== 'group' && (holds ? (holds.members ?? []).includes(i.id) : !hidden.has(i.id))).map(boxOf);
        // another group is somebody else's place: nothing new lands on it
        const walls = holds ? [] : groups.filter((g) => g.id !== open?.id && !(open && inside({ x: open.x, y: open.y }, g))).map(boxOf);
        let spots: { x: number; y: number }[];
        if (par) {
          const r = spotsBeside(boxOf(par), list.length, [...loose, ...walls], info);
          spots = r.spots; for (const m of r.push) { const c = this.item(m.id); if (c) this.docs.set(ITEM, m.id, { ...c, x: m.x, y: m.y }); }
          if (open) {
            const d = dims(open), PAD = 24;
            const need = { x: open.x, y: open.y, w: Math.max(d.w, ...spots.map((p) => p.x + 180 + PAD - open.x)), h: Math.max(d.h, ...spots.map((p) => p.y + 130 + PAD - open.y)) };
            const over = (t: SpotItem) => t.x < need.x + need.w && t.x + t.w > need.x && t.y < need.y + need.h && t.y + t.h > need.y;
            const foreign = [...loose.filter((t) => !inside(t, open)), ...walls];
            if (!foreign.some((t) => over(t))) { const g = this.item(open.id)!; this.docs.set(ITEM, g.id, { ...g, w: need.w, h: need.h }); }
            else {   // no room to grow: free cells inside the group, when there are enough
              const free: { x: number; y: number }[] = [];
              for (let y = open.y + 44; y + 130 + 12 <= open.y + d.h && free.length < list.length; y += 154) for (let x = open.x + 16; x + 180 + 12 <= open.x + d.w && free.length < list.length; x += 204) if (![...loose, ...free.map((f) => ({ ...f, w: 180, h: 130 }))].some((t) => x < t.x + t.w + 8 && x + 188 > t.x && y < t.y + t.h + 8 && y + 138 > t.y)) free.push({ x, y });
              if (free.length === list.length) spots = free;
            }
          }
        } else spots = [];
        list.forEach((a, i) => {
          const p = spots[i] ?? looseSpot(a, this.kindOf(a) ?? '', info.made.get(a) ?? Date.now(), [...this.items().filter((x) => x.kind !== 'group' && !hidden.has(x.id)).map(boxOf), ...walls], info);
          const it = this.addItem({ kind: 'asset', ref: a, x: Math.round(p.x), y: Math.round(p.y) }, 'Add asset'); out.push(it);
          if (holds) { const g = this.item(holds.id)!; this.docs.set(ITEM, g.id, { ...g, members: [...(g.members ?? []), it.id] }); }
        });
      }
      return assetIds.map((a) => out.find((i) => i.ref === a)!).filter(Boolean);
    });
  }
  private kindOf(assetId: string): string | undefined { return this.db.get<{ kind: string }>('SELECT kind FROM assets WHERE id = ?', assetId)?.kind; }

  update(id: string, patch: Partial<Omit<BoardItem, 'id' | 'kind'>>, label = 'Edit'): void {
    const cur = this.item(id);
    if (cur) this.docs.set(ITEM, id, { ...cur, ...patch }, label);
  }

  /** One undo step for any number of moves/resizes. */
  place(changes: { id: string; x: number; y: number; w?: number; h?: number }[], label = 'Move'): void {
    this.docs.batch(label, () => {
      for (const c of changes) {
        const cur = this.item(c.id);
        if (cur) this.docs.set(ITEM, c.id, { ...cur, x: c.x, y: c.y, ...(c.w !== undefined ? { w: c.w, h: c.h } : {}) });
      }
    });
  }

  /** Remove items and every edge touching them, as one undo step. Assets themselves are untouched. */
  remove(ids: string[]): void {
    const set = new Set(ids);
    this.docs.batch('Delete', () => {
      for (const e of this.edges()) if (set.has(e.from) || set.has(e.to)) this.docs.set(EDGE, e.id, undefined);
      for (const id of ids) this.docs.set(ITEM, id, undefined);
    });
  }

  connect(from: string, to: string, slot?: string): BoardEdge | undefined {
    if (from === to || !this.item(from) || !this.item(to)) return undefined;
    const dup = this.edges().find((e) => e.from === from && e.to === to && e.slot === slot);
    if (dup) return dup;
    const order = this.edges().reduce((m, x) => Math.max(m, x.order), 0) + 1;
    const e: BoardEdge = { id: uid(), from, to, order, ...(slot ? { slot } : {}) };
    this.docs.set(EDGE, e.id, e, 'Connect');
    return e;
  }
  disconnect(id: string): void { this.docs.set(EDGE, id, undefined, 'Disconnect'); }

  /** Put job outputs on the board: beside what they came from, else beside the item the job was started from. Existing items are reused. Returns the items, in order. */
  placeResults(originId: string, assetIds: string[]): BoardItem[] { return this.item(originId) ? this.placeNew(assetIds, originId) : []; }

  /** Lineage between items on the board: parent asset item -> child asset item, via the job that made it. */
  lineage(): LineageEdge[] {
    const byAsset = new Map<string, string[]>();
    for (const i of this.items()) if (i.kind === 'asset' && i.ref) (byAsset.get(i.ref) ?? byAsset.set(i.ref, []).get(i.ref)!).push(i.id);
    if (!byAsset.size) return [];
    const rows = this.db.all<{ parent: string; child: string; job_id: string }>(
      `SELECT DISTINCT i.asset_id AS parent, o.asset_id AS child, o.job_id FROM job_outputs o JOIN job_inputs i ON i.job_id = o.job_id`);
    const out: LineageEdge[] = [];
    for (const r of rows) {
      const ps = byAsset.get(r.parent), cs = byAsset.get(r.child);
      if (ps && cs) for (const p of ps) for (const c of cs) out.push({ from: p, to: c, jobId: r.job_id });
    }
    return out;
  }

  // ---- saved views (named viewport positions) ----
  views(): BoardViewPos[] { return this.docs.list<BoardViewPos>(VIEW).map((r) => r.value).sort((a, b) => a.name.localeCompare(b.name)); }
  saveView(name: string, x: number, y: number, zoom: number): BoardViewPos {
    const v: BoardViewPos = { id: uid(), name, x, y, zoom };
    this.docs.set(VIEW, v.id, v, 'Save view');
    return v;
  }
  deleteView(id: string) { this.docs.set(VIEW, id, undefined, 'Delete view'); }

  /**
   * Lay the board out by story: one framed group per scene (in order), one row per shot, its takes left to right.
   * Only items already on the board move. Assets that belong to no shot go in an "Unsorted" frame below.
   * Safe to run again: frames are found by scene id and updated in place. One undo step.
   */
  arrangeScenes(story: StoryStore, opts: { cellW?: number; rowH?: number; gap?: number } = {}): { moved: number; scenes: number } {
    const W = opts.cellW ?? 180, H = opts.rowH ?? 130, GAP = opts.gap ?? 24, PAD = 24, TOP = 44, BAND = 70;
    const items = this.items();
    // groups the user made (no scene id) are protected: what sits inside one stays exactly where it is
    const mine = items.filter((i) => i.kind === 'group' && !i.ref);
    const kept = new Set(items.filter((i) => i.kind === 'asset' && mine.some((g) => { const cx = i.x + W / 2, cy = i.y + H / 2; return cx >= g.x && cx <= g.x + (g.w ?? 520) && cy >= g.y && cy <= g.y + (g.h ?? 360); })).map((i) => i.id));
    const byAsset = new Map<string, BoardItem>();
    for (const i of items) if (i.kind === 'asset' && i.ref && !byAsset.has(i.ref) && !kept.has(i.id)) byAsset.set(i.ref, i);
    const frames = new Map<string, BoardItem>();
    for (const i of items) if (i.kind === 'group' && i.ref) frames.set(i.ref, i);
    const placed = new Set<string>();
    let moved = 0, y = 0, scenes = 0;
    this.docs.batch('Arrange by scene', () => {
      const frame = (key: string, name: string, x0: number, y0: number, w: number, h: number) => {
        const cur = frames.get(key);
        if (cur) this.docs.set(ITEM, cur.id, { ...cur, x: x0, y: y0, w, h, text: name });
        else this.addItem({ kind: 'group', ref: key, text: name, x: x0, y: y0, w, h });
      };
      for (const { scene, shots } of story.tree()) {
        const rows: BoardItem[][] = [];
        for (const sh of shots) {
          const row = sh.takes.map((t) => byAsset.get(t.assetId)).filter((i): i is BoardItem => !!i);
          if (row.length) rows.push(row);
        }
        if (!rows.length) continue;
        scenes++;
        rows.forEach((row, r) => row.forEach((it, c) => {
          const nx = PAD + c * (W + GAP), ny = y + TOP + r * H;
          if (it.x !== nx || it.y !== ny) { this.docs.set(ITEM, it.id, { ...it, x: nx, y: ny }); moved++; }
          placed.add(it.id);
        }));
        const cols = Math.max(...rows.map((r) => r.length));
        frame(scene.id, scene.name, 0, y, PAD * 2 + cols * W + (cols - 1) * GAP, TOP + rows.length * H + PAD / 2);
        y += TOP + rows.length * H + PAD / 2 + BAND;
      }
      const rest = items.filter((i) => i.kind === 'asset' && !placed.has(i.id) && !kept.has(i.id));
      if (rest.length) {
        const perRow = 8;
        rest.forEach((it, k) => {
          const nx = PAD + (k % perRow) * (W + GAP), ny = y + TOP + Math.floor(k / perRow) * H;
          if (it.x !== nx || it.y !== ny) { this.docs.set(ITEM, it.id, { ...it, x: nx, y: ny }); moved++; }
        });
        const rows = Math.ceil(rest.length / perRow);
        frame('unsorted', 'Unsorted', 0, y, PAD * 2 + Math.min(perRow, rest.length) * W + (Math.min(perRow, rest.length) - 1) * GAP, TOP + rows * H + PAD / 2);
      }
    });
    return { moved, scenes };
  }
}
