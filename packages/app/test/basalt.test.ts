import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { BasaltServer, DEFAULT_BASALT, basaltArgs, findModels, modelFiles, splitArgs } from '../src/main/basalt.ts';
import { LlmHub } from '../src/main/llmHub.ts';

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'basalt-'));

test('the settings become the options of "basalt serve"', () => {
  const s = { ...DEFAULT_BASALT, models: 'M', extra: '--top-k 20 --image-dir "C:\\my pics"' };
  assert.deepEqual(basaltArgs(s, 'qwen', 16384), ['serve', path.join('M', 'qwen.basalt'), '--alias', 'qwen', '--port', '8089', '--max-context', '16384', '--kv', 'int8', '--vision', 'dynamic', '--lazy', '--top-k', '20', '--image-dir', 'C:\\my pics']);
  assert.ok(!basaltArgs({ ...s, kv: '' }, 'q', 1).includes('--kv')); assert.deepEqual(splitArgs('  '), []);
});

test('models are found near basalt.exe', async () => {
  const d = tmp(), bin = path.join(d, 'Basalt', 'release', 'v1', 'bin'); mkdirSync(bin, { recursive: true }); mkdirSync(path.join(d, 'Models')); 
  writeFileSync(path.join(d, 'Models', 'b.basalt'), ''); writeFileSync(path.join(d, 'Models', 'a.basalt'), ''); writeFileSync(path.join(d, 'Models', 'a.log'), '');
  assert.equal(await findModels(path.join(bin, 'basalt.exe')), path.join(d, 'Models'));
  assert.deepEqual(await modelFiles(path.join(d, 'Models')), ['a', 'b']); assert.deepEqual(await modelFiles('nowhere'), []);
});

test('a Basalt started by the user is used as it is; another program on the port and a missing program are reported', async () => {
  let service = 'basalt'; const srv = http.createServer((_q, r) => r.end(JSON.stringify({ service }))); await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port, b = new BasaltServer(path.join(tmp(), 'n.json')), s = { ...DEFAULT_BASALT, exe: 'nope.exe', port };
  await b.ensure(s, 'q', 8192); assert.equal(b.state, 'external'); await b.stop(); assert.equal(await b.probe(port), 'basalt');
  service = 'x'; await assert.rejects(b.ensure(s, 'q', 8192), /Another program/);
  await new Promise((r) => { srv.close(r); srv.closeAllConnections(); }); await assert.rejects(b.ensure(s, 'q', 8192), /basalt\.exe is not at/); assert.equal(b.state, 'stopped');
});

test('a program that ends at once is reported with what it said', async () => {
  const d = tmp(); writeFileSync(path.join(d, 'q.basalt'), ''); const note = path.join(d, 'n.json'), b = new BasaltServer(note);
  await assert.rejects(b.ensure({ ...DEFAULT_BASALT, exe: process.execPath, models: d, port: 18999 }, 'q', 8192), /did not start .*serve/s);
  assert.equal(b.state, 'stopped'); assert.ok(!existsSync(note));
});

test('the app runs Basalt only when it is chosen and the address is its own', async () => {
  const d = tmp(); writeFileSync(path.join(d, 'llm.json'), JSON.stringify({ url: 'http://127.0.0.1:8089/v1' }));
  const hub = new LlmHub({ settings: path.join(d, 'llm.json'), bundled: d, user: d }); await hub.init();
  assert.equal(hub.managed, false); assert.equal(hub.client.restart, undefined);
  await hub.set({ basalt: { exe: 'x.exe' } }); assert.equal(hub.managed, true); assert.equal(hub.s.basalt.kv, 'int8'); assert.equal(hub.client.backend, 'basalt'); assert.ok(hub.client.restart);
  await hub.set({ url: 'http://127.0.0.1:1234/v1' }); assert.equal(hub.managed, false); assert.equal(hub.client.backend, 'auto');
  await hub.set({ url: 'http://127.0.0.1:8089/v1', backend: 'unsloth' }); assert.equal(hub.managed, false);
});
