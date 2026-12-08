import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as os from 'node:os';
import * as path from 'node:path';
import { existsSync, mkdtempSync } from 'node:fs';
import { Project, isPurged } from '../src/index.ts';

test('delete forever: a generated file leaves the disk, history keeps its marker, shots forget it, the same content returns', async () => {
  const p = await Project.create(path.join(mkdtempSync(path.join(os.tmpdir(), 'purge-')), 'p'), 'P');
  const a = await p.assets.importBuffer(Buffer.from('made by a job'), 'png');
  p.jobs.recordDone('edit', [], [{ assetId: a.id, role: 'result' }], {});
  const story = p.manual.ensureStory(); const sh = p.manual.addShot(story.id, 'Shot');
  p.manual.addExtra(sh.id, 'clip', a.id); p.manual.setPick(sh.id, 'clip', a.id);
  p.manual.giveRef(story.id, [sh.id], { asset: a.id, name: 'n', group: 'g', role: 'other' });

  assert.equal(await p.assets.purge(a.id), true);
  p.manual.forget([a.id]);
  assert.equal(existsSync(p.assets.pathFor(a)), false);
  assert.equal(isPurged(p.assets.get(a.id)!), true);
  assert.deepEqual(await p.assets.verify(), []);
  const after = p.manual.shot(sh.id)!;
  assert.deepEqual([after.clip.pick, after.clip.extra, after.frame.inputs, p.manual.view().refs], [undefined, [], [], []]);

  const again = await p.assets.importBuffer(Buffer.from('made by a job'), 'png');
  assert.deepEqual([again.id, isPurged(again), existsSync(p.assets.pathFor(again))], [a.id, false, true]);
  p.close();
});
