import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addLine, shared, moveTo, readFile, emptyFile, type Card } from '../src/renderer/batch/model.ts';
import { jobsByCard, pickOf, statusOf } from '../src/renderer/batch/results.ts';

const card = (id: string, extra: Partial<Card> = {}): Card => ({ id, draft: { profileId: 'p', values: {}, inputs: {}, title: id }, ...extra });

test('a shared line is added after what each card already says', () => {
  assert.equal(addLine('', 'slow push in'), 'slow push in');
  assert.equal(addLine('a fox runs,', 'slow push in'), 'a fox runs, slow push in');
  assert.equal(addLine('A fox runs.', 'Slow push in.'), 'A fox runs. Slow push in.');
  assert.equal(addLine('a fox runs', '  '), 'a fox runs');
});

test('several cards show a value only when they agree', () => {
  assert.deepEqual(shared([5, 5]), { value: 5, mixed: false });
  assert.deepEqual(shared([5, 6]), { value: undefined, mixed: true });
});

test('cards are dragged into order', () => {
  const ids = (l: Card[]) => l.map((c) => c.id).join('');
  const l = ['a', 'b', 'c', 'd'].map((x) => card(x));
  assert.equal(ids(moveTo(l, new Set(['c', 'd']), 'a')), 'cdab');
  assert.equal(ids(moveTo(l, new Set(['a']), null)), 'bcda');
  assert.equal(ids(moveTo(l, new Set(['a']), 'a')), 'abcd');
  assert.equal(ids(moveTo(l, new Set(['a']), 'b')), 'bacd');   // one step right
  assert.equal(ids(moveTo(l, new Set(['d']), 'c')), 'abdc');   // one step left
});

test('a saved batch comes back without waits, and a damaged one is replaced', () => {
  const f = emptyFile();
  f.list[0]!.cards = [card('a', { run: { state: 'writing' } }), card('b', { run: { state: 'failed', error: 'x' } })];
  const back = readFile(JSON.stringify(f)).list[0]!.cards;
  assert.equal(back[0]!.run, undefined); assert.equal(back[1]!.run!.state, 'failed');
  assert.equal(readFile('nonsense').list.length, 1);
});

test('a card reads its results and state from the jobs tagged with it', () => {
  const job = (id: string, status: string, out: string[] = []) => ({ id, status, profile_id: 'p', created_at: id, params: '{"__batch":"a"}', outputs: out.map((assetId) => ({ assetId })), error: null, progress: 0.5 });
  const j = jobsByCard([job('1', 'done', ['x']), job('2', 'done', ['y']), job('3', 'queued')] as never).get('a')!;
  assert.deepEqual(j.done, ['x', 'y']); assert.equal(j.queued, 1);
  assert.equal(pickOf(card('a'), j.done), 'y'); assert.equal(pickOf(card('a', { pick: 'x' }), j.done), 'x');
  assert.equal(statusOf(card('a'), j, {}, 2, false, undefined).word, 'Queued');
  assert.equal(statusOf(card('a'), undefined, {}, 2, false, undefined).word, 'Done · 2');
  assert.equal(statusOf(card('a'), undefined, {}, 0, false, 'Needs a prompt').word, 'Needs a prompt');
});
