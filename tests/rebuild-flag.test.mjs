// 作り直しの印（scripts/rebuild-flag.mjs、2026-12-05 保留159）。ネットワークは使わない（偽の fetch）
import test from 'node:test'; import assert from 'node:assert/strict';
import {mkdtemp, mkdir, copyFile, writeFile, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {rebuildAllowed, FLAG, DONE} from '../scripts/rebuild-flag.mjs';
import {restoreCli, sha256, RETRY_WAITS} from '../scripts/restore-flows.mjs';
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

const run = (root, files) => restoreCli({base: BASE, root, now: NOW, interval: 0, log: () => {}, wait: async () => {}, today: '2026-12-05',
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

// 2026-12-31：一時的とみられる失敗の読み直し（配置の直後は新旧のファイルが混ざって届くことがある）
const siteOf = mark => {
  const files = {}, times = Array.from({length: 48}, (_, i) => `2026-12-05T${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}:00`);
  for (const name of SPLIT_FLOWS) files[`data/${name}.json`] = Buffer.from(JSON.stringify({schemaVersion: local.datasets.find(d => d.url === `./data/${name}.json`).schemaVersion, days: [{date: '2026-12-05', actual: {times, lines: [{id: 'a', values: Array(48).fill(1)}]}, capacities: []}], updatedAt: mark}));
  files['data/catalog.json'] = Buffer.from(JSON.stringify({...local, datasets: local.datasets.map(d => d.purpose === 'flow' && files[d.url.slice(2)] ? {...d, sha256: sha256(files[d.url.slice(2)])} : d)}));
  return files;
};
/** pass(k)：k 巡目（カタログの要求ごとに1つ進む）のサイト。値は中身・HTTP の番号・投げる例外 */
async function retryRun(root, pass, extra = {}) {
  const out = {waits: [], logs: [], calls: 0, passes: 0, stamps: new Set()};
  const fetchImpl = async url => {
    const u = new URL(url), key = u.pathname.replace('/grid-map/', ''); out.calls++; if (key === 'data/catalog.json') { out.passes++; out.stamps.add(u.searchParams.get('t')); }
    const v = pass(out.passes)[key];
    if (v instanceof Error) throw v;
    return v === undefined ? new Response('no', {status: 404}) : typeof v === 'number' ? new Response('', {status: v}) : new Response(v, {status: 200});
  };
  try { out.result = await restoreCli({base: BASE, root, now: NOW, interval: 0, today: '2026-12-05', fetchImpl, log: m => out.logs.push(m), wait: async ms => { out.waits.push(ms); await new Promise(r => setTimeout(r, 2)); }, ...extra}); } catch (e) { out.error = e; }
  return out;
}
const flowsIn = root => SPLIT_FLOWS.filter(n => existsSync(join(root, `public/data/${n}.json`)));
const old = siteOf('old'), fresh = siteOf('new'), mixed = {...fresh, 'data/tokyo-flow.json': old['data/tokyo-flow.json']};
const failure = code => Object.assign(new TypeError('fetch failed'), {cause: {code}});

test('読み直し：新旧の混在は、カタログから全部読み直して新しい中身だけを書く', async () => {
  const root = await rootDir(), r = await retryRun(root, k => k === 1 ? mixed : fresh);
  assert.equal(r.error, undefined); assert.deepEqual(r.waits, [30000]); assert.equal(r.passes, 2); assert.equal(r.stamps.size, 2, '?t も新しくする');
  for (const n of SPLIT_FLOWS) assert.deepEqual(await readFile(join(root, `public/data/${n}.json`)), fresh[`data/${n}.json`]);
  assert.equal(r.logs.filter(l => /^::warning::読み戻しをやり直す（1\/3回目、30秒後）：sha256 が一致しない/.test(l)).length, 1);
});
test('読み直し：3回読み直しても合わなければ、何も書かずに失敗', async () => {
  const root = await rootDir(), r = await retryRun(root, () => mixed);
  assert.match(r.error.message, /sha256 が一致しない/); assert.deepEqual(r.waits, RETRY_WAITS); assert.equal(r.passes, 4); assert.deepEqual(flowsIn(root), []);
});
test('読み直し：404・429・5xx・接続の失敗・時間切れは読み直す', async () => {
  const cut = () => new ReadableStream({pull(c) { c.error(new TypeError('terminated')); }});
  for (const v of [undefined, 429, 503, failure('ECONNRESET'), new DOMException('timeout', 'TimeoutError'), 'cut']) for (const key of ['data/catalog.json', 'data/chubu-flow.json']) {
    const r = await retryRun(await rootDir(), k => k > 1 ? fresh : {...fresh, [key]: v === 'cut' ? cut() : v});
    assert.equal(r.error, undefined, key + ' ' + v); assert.deepEqual(r.waits, [30000], key + ' ' + v);
  }
});
test('読み直し：転送・4xx・証明書の誤り・形式や url の誤りは1巡で失敗', async () => {
  const c = f => { const j = JSON.parse(fresh['data/catalog.json']); f(j.datasets.find(d => d.url === './data/kyushu-flow.json')); return Buffer.from(JSON.stringify(j)); };
  const bad = Buffer.from('{}');
  for (const [label, edit] of [['転送', {'data/chubu-flow.json': 302}], ['403', {'data/chubu-flow.json': 403}], ['証明書', {'data/chubu-flow.json': failure('UNABLE_TO_VERIFY_LEAF_SIGNATURE')}], ['証明書の期限', {'data/catalog.json': failure('CERT_HAS_EXPIRED')}],
    ['カタログの形', {'data/catalog.json': 'x'}], ['schemaVersion', {'data/catalog.json': c(d => { d.schemaVersion = 99; })}], ['url', {'data/catalog.json': c(d => { d.url = './evil.json'; })}], ['sha256 なし', {'data/catalog.json': c(d => { delete d.sha256; })}],
    ['照合に合った中身の誤り', {'data/kyushu-flow.json': bad, 'data/catalog.json': c(d => { d.sha256 = sha256(bad); })}]]) {
    const root = await rootDir(), r = await retryRun(root, () => ({...fresh, ...edit}));
    assert.ok(r.error, label); assert.deepEqual(r.waits, [], label); assert.equal(r.passes, 1, label); assert.deepEqual(flowsIn(root), [], label);
  }
});
test('読み直し：前回分なしで始められる実行では読み直さない（不一致のあとの 404 で空から始めない）', async () => {
  for (const [flag, extra] of [[{date: '2026-12-05'}, {}], [undefined, {initial: true}]]) {
    const root = await rootDir(flag), r = await retryRun(root, k => k === 1 ? mixed : {}, extra);
    assert.match(r.error.message, /sha256 が一致しない/); assert.deepEqual(r.waits, []); assert.equal(startedEmpty(root), false);
  }
});
test('読み直し：正常なら待たず、要求は11回。開始から10分を過ぎる読み直しは始めない', async () => {
  const ok = await retryRun(await rootDir(), () => fresh); assert.deepEqual(ok.waits, []); assert.equal(ok.calls, 11); assert.deepEqual(ok.logs.filter(l => /warning/.test(l)), []);
  let t = 0; const slow = await retryRun(await rootDir(), () => mixed, {clock: () => (t += 290000)});
  assert.ok(slow.error); assert.deepEqual(slow.waits, [30000], '2回目の前に10分を超える');
});
