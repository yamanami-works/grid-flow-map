// 作り直しの印（scripts/rebuild-flag.mjs、2026-12-05 保留159）。ネットワークは使わない（偽の fetch）
import test from 'node:test'; import assert from 'node:assert/strict';
import {mkdtemp, mkdir, copyFile, writeFile, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {rebuildAllowed, FLAG, DONE} from '../scripts/rebuild-flag.mjs';
import {restoreCli, sha256} from '../scripts/restore-flows.mjs';
import {startedEmpty, validateFlows} from '../scripts/validate-flows.mjs';
import {SPLIT_FLOWS} from '../scripts/flow-split.mjs';

const BASE = 'https://example.github.io/grid-map/';
const NOW = new Date('2026-12-05T03:00:00Z'); // 日本時間 2026-12-05 12:00
const local = JSON.parse(await readFile(new URL('../public/data/catalog.json', import.meta.url), 'utf8'));

async function rootDir(flag) {
  const root = await mkdtemp(join(tmpdir(), 'grid-rebuild-'));
  await mkdir(join(root, 'public/data'), {recursive: true});
  await mkdir(join(root, 'config'), {recursive: true});
  await copyFile(new URL('../public/data/catalog.json', import.meta.url), join(root, 'public/data/catalog.json'));
  if (flag !== undefined) await writeFile(join(root, FLAG), typeof flag === 'string' ? flag : JSON.stringify(flag));
  return root;
}

test('印：ファイルなし→無効、日本時間の今日・前日→有効、2日前・未来→無効', async () => {
  assert.equal(rebuildAllowed({root: await rootDir(), now: NOW}), false);
  assert.equal(rebuildAllowed({root: await rootDir({date: '2026-12-05'}), now: NOW}), true);
  assert.equal(rebuildAllowed({root: await rootDir({date: '2026-12-04'}), now: NOW}), true);
  assert.equal(rebuildAllowed({root: await rootDir({date: '2026-12-03'}), now: NOW}), false, '2日前は期限切れ');
  assert.equal(rebuildAllowed({root: await rootDir({date: '2026-12-06'}), now: NOW}), false, '未来');
  // 日本時間の0時をまたぐ：UTC 12/4 15:30 は日本時間 12/5 0:30
  assert.equal(rebuildAllowed({root: await rootDir({date: '2026-12-04'}), now: new Date('2026-12-04T15:30:00Z')}), true);
  assert.equal(rebuildAllowed({root: await rootDir({date: '2026-12-03'}), now: new Date('2026-12-04T15:30:00Z')}), false);
});

test('印：形・暦の誤りは例外（配置しない）', async () => {
  for (const bad of ['not json', {}, {date: '2026-12-5'}, {date: 20261205}, {date: '2026-12-05', extra: 1}, ['2026-12-05'], {date: '2026-02-30'}, {date: '2026-13-01'}]) {
    const root = await rootDir(bad);
    assert.throws(() => rebuildAllowed({root, now: NOW}), /rebuild-from-empty/, JSON.stringify(bad));
  }
});

const run = (root, files) => restoreCli({base: BASE, root, now: NOW, interval: 0, log: () => {}, today: '2026-12-05',
  fetchImpl: async url => { const key = new URL(url).pathname.replace('/grid-map/', ''); return key in files ? new Response(files[key], {status: 200}) : new Response('no', {status: 404}); }});

test('印あり・サイトが 404：空から始めて DONE を書き、validate は前回分のないデータの比較を飛ばす', async () => {
  const root = await rootDir({date: '2026-12-05'});
  const r = await run(root, {});
  assert.equal(r.initial, true);
  assert.ok(existsSync(join(root, DONE)));
  assert.equal(startedEmpty(root), true);
  const day = {date: '2026-12-05', actual: {times: Array.from({length: 48}, (_, i) => `2026-12-05T${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}:00`), lines: [{id: 'a', values: Array(48).fill(1)}]}, capacities: []};
  for (const name of SPLIT_FLOWS) await writeFile(join(root, `public/data/${name}.json`), JSON.stringify({days: [day]}));
  const v = await validateFlows({prevDir: join(root, 'none'), curDir: join(root, 'public/data'), initial: startedEmpty(root), now: NOW});
  assert.deepEqual(v.errors, []);
});

test('印なし・サイトが 404：失敗し、DONE は書かない（前回の DONE も消す）', async () => {
  const root = await rootDir();
  await mkdir(join(root, 'tmp'), {recursive: true}); await writeFile(join(root, DONE), 'old');
  await assert.rejects(run(root, {}), /カタログがない/);
  assert.equal(startedEmpty(root), false);
});

test('印が期限切れ・サイトが 404：失敗する', async () => {
  await assert.rejects(run(await rootDir({date: '2026-12-01'}), {}), /カタログがない/);
});

test('印あり・サイトが正常：普段どおり読み戻し、DONE は書かない', async () => {
  const files = {};
  const body = name => Buffer.from(JSON.stringify({schemaVersion: local.datasets.find(d => d.url === `./data/${name}.json`).schemaVersion, days: [{date: '2026-12-05', actual: {times: Array.from({length: 48}, (_, i) => `2026-12-05T${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}:00`), lines: [{id: 'a', values: Array(48).fill(1)}]}, capacities: []}], updatedAt: 'x'}));
  for (const name of SPLIT_FLOWS) files[`data/${name}.json`] = body(name);
  files['data/catalog.json'] = Buffer.from(JSON.stringify({...local, datasets: local.datasets.map(d => d.purpose === 'flow' && files[d.url.slice(2)] ? {...d, sha256: sha256(files[d.url.slice(2)])} : d)}));
  const root = await rootDir({date: '2026-12-05'});
  const r = await run(root, files);
  assert.equal(r.initial, false);
  assert.equal(r.restored.length, 10);
  assert.equal(startedEmpty(root), false);
});
