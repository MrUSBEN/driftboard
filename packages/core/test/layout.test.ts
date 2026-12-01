import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrangeFamilies, layoutInfo, looseGroups, spotsBeside, blockCols, type LayoutJob, type LNode } from '../src/layout.ts';

let t = 0; const at = () => new Date(1.7e12 + t++ * 60_000).toISOString();
const job = (out: string[], ins: [string, string][], params: object = {}, more: Partial<LayoutJob> = {}): LayoutJob => ({ id: 'j' + t, kind: 'generate', profile_id: 'p', params: JSON.stringify(params), origin: null, created_at: at(), inputs: ins.map(([assetId, role], idx) => ({ assetId, role, idx })), outputs: out.map((assetId) => ({ assetId })), ...more });
const node = (a: string, x = 0, y = 0, kind = 'image'): LNode => ({ id: 'i' + a, asset: a, x, y, w: 180, h: 130, kind });
const overlap = (m: { x: number; y: number }[]) => m.some((a, i) => m.some((b, k) => k > i && Math.abs(a.x - b.x) < 180 && Math.abs(a.y - b.y) < 130));

test('the main parent: the edited picture, the continued clip, not the shared reference', () => {
  const jobs = [
    job(['e1'], [['pic', 'images'], ['face', 'images']], { prompt: 'a' }),
    job(['cut'], [['clipA', 'clip']], {}, { kind: 'guide' }),
    job(['clipB'], [['cut', 'guide_start'], ['face', 'refs']], { prompt: 'b' }),
    job(['r1'], [['face', 'refs'], ['one', 'refs']], { prompt: 'c' }), job(['r2'], [['face', 'refs'], ['two', 'refs']], { prompt: 'd' }),
  ];
  const i = layoutInfo(jobs, () => undefined);
  assert.equal(i.parent.get('e1'), 'pic'); assert.equal(i.parent.get('clipB'), 'clipA'); assert.equal(i.parent.get('r1'), 'one'); assert.equal(i.parent.get('r2'), 'two');
  assert.deepEqual(i.refUses.get('face'), ['e1', 'clipB', 'r1', 'r2']);
});
test('28 children of one picture make a block, not a column', () => {
  const kids = Array.from({ length: 28 }, (_, i) => 'k' + i);
  const i = layoutInfo([...kids.map((k) => job([k], [['root', 'images']], { prompt: 'same' }))], () => undefined);
  const m = arrangeFamilies([node('root'), ...kids.map((k) => node(k))], i), w = Math.max(...m.map((p) => p.x)) + 180, h = Math.max(...m.map((p) => p.y)) + 130;
  assert.ok(!overlap(m)); assert.ok(h < 1000 && w < 1700, `${w}x${h}`);
  const root = m.find((p) => p.id === 'iroot')!; assert.ok(m.every((p) => p.id === 'iroot' || p.x > root.x));
});
test('a family with branches stays tidy; a shared picture sits left of it; nothing overlaps', () => {
  const jobs = [job(['a', 'b', 'c'], [['src', 'images'], ['ref', 'images']], { prompt: '1' })];
  for (const x of ['a', 'b', 'c']) { jobs.push(job([x + '1', x + '2'], [[x, 'first_frame'], ['ref', 'refs']], { prompt: x })); jobs.push(job([x + '9'], [[x + '1', 'source']], { op: 'trim' }, { kind: 'edit' })); }
  const i = layoutInfo(jobs, () => undefined), all = ['src', 'ref', 'a', 'b', 'c', 'a1', 'a2', 'b1', 'b2', 'c1', 'c2', 'a9', 'b9', 'c9'];
  const m = arrangeFamilies(all.map((x) => node(x)), i), p = new Map(m.map((x) => [x.id.slice(1), x]));
  assert.ok(!overlap(m)); assert.ok(p.get('ref')!.x < p.get('src')!.x && p.get('src')!.x < p.get('a')!.x && p.get('a')!.x < p.get('a1')!.x && p.get('a1')!.x < p.get('a9')!.x);
});
test('loose things group by kind, batch and time', () => {
  t = 0; const jobs = [job(['m1'], [], { prompt: 'x' }), job(['m2'], [], { prompt: 'x' }), job(['v1'], [], { prompt: 'v' })]; t += 300; jobs.push(job(['m3'], [], { prompt: 'y' }));
  const g = looseGroups([node('m1'), node('v1', 0, 0, 'video'), node('m3'), node('m2')], layoutInfo(jobs, () => undefined)).map((x) => x.map((n) => n.asset).join());
  assert.deepEqual(g.sort(), ['m1,m2', 'm3', 'v1']);
});
test('new results fill the block beside the parent, push only their own family, else go near', () => {
  const jobs = [job(['k1', 'k2', 'k3'], [['p', 'images']]), job(['g'], [['k1', 'source']], {}, { kind: 'edit' })]; const i = layoutInfo(jobs, () => undefined);
  const box = (a: string, x: number, y: number) => ({ id: 'i' + a, asset: a, x, y, w: 180, h: 130 });
  const par = box('p', 0, 0);
  assert.deepEqual(spotsBeside(par, 1, [par], layoutInfo([], () => undefined)).spots[0], { x: 244, y: 0, w: 180, h: 130 });
  const r = spotsBeside(par, 3, [par, box('k1', 244, 0), box('k2', 448, 0), box('k3', 652, 0)], i);
  assert.equal(r.push.length, 0); assert.ok(r.spots.every((s) => s.x >= 244 && s.y >= 0)); assert.equal(new Set(r.spots.map((s) => s.x + ',' + s.y)).size, 3);
  // a wall of foreign boxes: nothing is pushed, the results still land near
  const wall = Array.from({ length: 60 }, (_, k) => box('f' + k, 244 + (k % 6) * 204, Math.floor(k / 6) * 154));
  const n = spotsBeside(par, 2, [par, ...wall], i); assert.equal(n.push.length, 0);
  assert.ok(n.spots.every((s) => ![par, ...wall].some((w) => Math.abs(w.x - s.x) < 180 && Math.abs(w.y - s.y) < 130)));
  assert.ok(blockCols(28) === 6 && blockCols(2) === 1);
});
