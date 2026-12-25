import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { buildHistory, clearRisk, relatives, historyFacts, Project, type HAsset, type HJob } from '../src/index.ts';
import { tmpDir } from './helpers.ts';

const DAY = 24 * 3600 * 1000, NOW = 100 * DAY;
const a = (id: string, kind = 'image', t = 1, extra: Partial<HAsset> = {}): HAsset => ({ id, kind, bytes: 100, created: t * 1000, purged: false, ...extra });
const j = (id: string, ins: string[], outs: string[], t = 1, extra: Partial<HJob> = {}): HJob => ({ id, kind: 'generate', profileId: 'img', prompt: 'p', created: t * 1000, status: 'done', inputs: ins, outputs: outs, ...extra });

// frames f1..f3 from one prompt; f2 picked into clip c1; c1 continued into c2 (via held frames h1); c2 on a film
const assets = [a('f1'), a('f2', 'image', 2), a('f3', 'image', 3), a('c1', 'video', 4), a('cX', 'video', 5), a('h1', 'video', 6), a('c2', 'video', 7), a('imp', 'image', 0), a('j2', 'video', 8)];
const jobs = [
  j('J1', [], ['f1'], 1), j('J2', [], ['f2'], 2), j('J3', [], ['f3'], 3),
  j('J4', ['f2'], ['c1'], 4, { profileId: 'vid' }), j('J5', ['f2'], ['cX'], 5, { profileId: 'vid', prompt: 'other' }),
  j('J6', ['c1'], ['h1'], 6, { kind: 'guide', profileId: null, prompt: undefined }),
  j('J7', ['h1', 'f2'], ['c2'], 7, { profileId: 'vid', prompt: 'q' }),
  j('J8', ['c2'], ['j2'], 8, { kind: 'edit', op: 'joinTrim2', profileId: null, prompt: undefined }),
];
const holds = [{ assetId: 'j2', why: 'Film "Main"', hard: true }];

test('labels: used, needed through the whole chain, helper, own file, leftovers', () => {
  const h = buildHistory(assets, jobs, holds, new Set(), NOW);
  const L = (id: string) => h.assets[id]!.label;
  assert.equal(L('j2'), 'used');
  for (const id of ['c2', 'h1', 'c1', 'f2']) assert.equal(L(id), 'needed', id);
  assert.equal(L('imp'), 'own');
  assert.equal(L('f1'), 'leftover'); assert.equal(L('f3'), 'leftover');
  assert.equal(L('cX'), 'leftover');
  assert.ok(h.assets.j2!.locked && !h.assets.f1!.locked);
  assert.ok(h.assets.f1!.pre && !h.assets.imp!.pre && !h.assets.c2!.pre);
});

test('without a film: files something was made from and named ones are probably used', () => {
  const h = buildHistory(assets, jobs, [], new Set(), NOW);
  assert.equal(h.assets.f2!.label, 'likely');   // clips were made from it
  assert.equal(h.assets.c1!.label, 'likely');
  assert.equal(h.assets.f1!.label, 'leftover');
  const named = buildHistory(assets.map((x) => (x.id === 'f1' ? { ...x, named: true } : x)), jobs, [], new Set(), NOW);
  assert.equal(named.assets.f1!.label, 'likely');
  assert.equal(h.assets.j2!.label, 'helper');
});

test('recent files are not suggested; keep decisions keep the whole trail', () => {
  const h = buildHistory(assets, jobs, [], new Set(['cX']), 7 * 1000 + DAY - 1);
  assert.equal(h.assets.c2!.label, 'recent'); assert.ok(!h.assets.c2!.locked && !h.assets.c2!.pre);   // never suggested, but the user may clear it
  const k = buildHistory(assets, jobs, [], new Set(['cX']), NOW);
  assert.equal(k.assets.cX!.label, 'kept'); assert.equal(k.assets.f2!.label, 'needed');
});

test('flow rows: one chain per connected work, a branch gets its own row', () => {
  const h = buildHistory(assets, jobs, holds, new Set(), NOW);
  const node = (asset: string) => h.nodes.find((n) => n.outputs.includes(asset))!;
  assert.equal(node('c1').chain, node('c2').chain);
  assert.equal(node('f1'), node('f3'));   // one prompt tried three times in a row: one stack
  assert.deepEqual(node('f1').outputs, ['f1', 'f2', 'f3']);
  assert.notEqual(node('imp').chain, node('f2').chain);
  assert.notEqual(node('c1').row, node('cX').row);   // two clips from one frame
  assert.equal(node('c1').row, node('h1').row);
  assert.ok(node('c2').col > node('c1').col);
});

test('clear risk: locked files blocked, kept files made from a cleared one are named', () => {
  const h = buildHistory(assets, jobs, holds, new Set(), NOW);
  const r = clearRisk(h, ['j2', 'f2', 'f1']);
  assert.deepEqual(r.blocked.map((b) => b.id), ['j2']);
  const w = r.warn.find((x) => x.id === 'f2')!;
  assert.ok(w.feeds.includes('c2') && w.feeds.includes('c1'));
  assert.equal(r.warn.find((x) => x.id === 'f1'), undefined);
  const rel = relatives(h, 'c1');
  assert.ok(rel.up.has('f2') && rel.down.has('c2') && rel.down.has('j2') && !rel.down.has('cX'));
});

test('only films and jobs lock a file; a softer use and files picked to stay are warned about', () => {
  const h = buildHistory(assets, jobs, [{ assetId: 'j2', why: 'Film "Main"', hard: true }, { assetId: 'cX', why: 'An Edit document' }], new Set(), NOW);
  assert.equal(h.assets.cX!.label, 'busy'); assert.ok(!h.assets.cX!.locked && !h.assets.cX!.pre && h.assets.j2!.locked);
  const g = buildHistory(assets, jobs, [], new Set(), NOW);   // cX is a leftover made from f2
  const feeds = (stay?: Set<string>) => clearRisk(g, ['f2', 'c1', 'h1', 'c2', 'j2'], stay).warn.find((w) => w.id === 'f2')?.feeds ?? [];
  assert.ok(!feeds().includes('cX')); assert.ok(feeds(new Set(['cX'])).includes('cX'));
});

test('archive: files on a timeline and the pictures that directly made them, looking through edits', () => {
  const xs = [...assets, a('f0', 'image', 1)], js = [...jobs.filter((x) => x.id !== 'J2'), j('J2', ['f0'], ['f2'], 2, { prompt: 'from f0' })];
  const film = (id: string) => buildHistory(xs, js, holds, new Set(), NOW).assets[id]!.film;
  assert.equal(film('j2'), 'clip');      // a join copy on the timeline
  assert.equal(film('f2'), 'source');    // the picture behind it
  for (const id of ['f0', 'c2', 'h1', 'c1', 'f1', 'imp']) assert.equal(film(id), undefined, id);   // earlier steps and the rest are optional
});

test('facts come from the database in one go', async () => {
  const p = await Project.create(path.join(await tmpDir(), 'p'), 'T');
  const x = await p.assets.importBuffer(Buffer.from('x'), 'png'), y = await p.assets.importBuffer(Buffer.from('y'), 'mp4');
  const jb = p.jobs.create({ kind: 'generate', profileId: 'vid', params: { prompt: 'a cat' }, inputs: [{ assetId: x.id, role: 'first' }] });
  p.jobs.transition(jb.id, 'running'); p.jobs.transition(jb.id, 'done', { outputs: [{ assetId: y.id, role: 'out' }] });
  const f = historyFacts(p.db);
  assert.equal(f.assets.length, 2); assert.ok(f.assets.every((q) => q.created > 0));
  const fj = f.jobs[0]!; assert.equal(fj.prompt, 'a cat'); assert.deepEqual(fj.inputs, [x.id]); assert.deepEqual(fj.outputs, [y.id]);
  p.close();
});

test('flow rows: chains that do not overlap in time share a row', () => {
  const xs = [a('p1', 'image', 1), a('q', 'image', 3000), a('p2', 'image', 5000), a('v2', 'video', 5001)];
  const js = [j('A', [], ['p1'], 1), j('Q', [], ['q'], 3000, { prompt: 'q' }), j('B', [], ['p2'], 5000, { prompt: 'x' }), j('C', ['p2'], ['v2'], 5001, { profileId: 'vid' })];
  const h = buildHistory(xs, js, [], new Set(), NOW);
  assert.equal(h.rows, 2);   // q sits right after p1, so it takes a second row; the p2 chain fits back in the first
  assert.equal(h.nodes.find((n) => n.outputs.includes('p1'))!.row, h.nodes.find((n) => n.outputs.includes('v2'))!.row);
});
