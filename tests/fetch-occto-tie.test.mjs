// 2026-11-02 セキュリティレビュー E：連系線潮流実績の取得（scripts/fetch-occto-tie.mjs）。ネットワークは使わず、偽の fetch で応答を返す。書き込みは一時フォルダだけ
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {fetchOcctoTie} from '../scripts/fetch-occto-tie.mjs';
import {tieTime, TIE_ROWS} from '../scripts/tie-csv.mjs';

// Shift_JIS に変換する（Node には符号化がないので、2バイトの並びを復号して対応表を作る）
const sjisMap = (() => { const m = new Map(), dec = new TextDecoder('shift_jis');
  for (let a = 0x81; a <= 0xfc; a++) for (let b = 0x40; b <= 0xfc; b++) { const ch = dec.decode(new Uint8Array([a, b])); if (ch.length === 1 && !m.has(ch)) m.set(ch, [a, b]); }
  return m; })();
const sjis = s => Uint8Array.from([...s].flatMap(c => c.charCodeAt(0) < 0x80 ? [c.charCodeAt(0)] : sjisMap.get(c)));
const HEAD = '連系線,対象日付,対象時刻,運用容量(順方向),運用容量(逆方向),広域調整枠(順方向),広域調整枠(逆方向),マージン(順方向),マージン(逆方向),空容量(順方向),空容量(逆方向),計画潮流(順方向),計画潮流(逆方向),潮流実績,運用容量拡大分(順方向),運用容量拡大分(逆方向)';
const goodCsv = (f = i => tieTime(i)) => [HEAD, ...Array.from({length: TIE_ROWS}, (_, i) => ['本四連系線', '2026/11/02', f(i), 1200, -1200, 0, 0, 0, 0, 0, 0, 0, 0, -1000, 0, 0].join(','))].join('\r\n') + '\r\n';
const search = JSON.stringify({root: {errMessage: [], bizRoot: {header: {spcDayHdn: {value: 'd'}, sntkTgtRklCdHdn: {value: 'c'}, searchReqHdn: {value: '本四連系線'}, updDaytime: {value: 'u'}}}}});
const ok = JSON.stringify({root: {errMessage: [], bizRoot: {header: {downloadKey: {value: 'k'}, requestToken: {value: 't'}}}}});

/** 応答の列を順に返す偽の fetch。各要素は Response を作る関数 */
function fake(list) { const calls = []; return {calls, fetchImpl: async (url, init) => { calls.push({url, init}); const f = list.shift(); assert.ok(f, 'unexpected request ' + url); return f(); }}; }
const res = (body, status = 200) => () => new Response(body, {status});
const login = [res('<html>'), res('<html>')];
const run = async (list, codes = ['09']) => { const dir = mkdtempSync(join(tmpdir(), 'tie-')), f = fake(list);
  try { const files = await fetchOcctoTie({date: '2026-11-02', codes, dir, fetchImpl: f.fetchImpl, wait: async () => {}, log: () => {}}); return {files, dir, calls: f.calls}; }
  catch (e) { rmSync(dir, {recursive: true, force: true}); throw e; } };

test('連系線の取得：正常なら CSV を UTF-8 で保存し、sha256 は保存した文字列から（以前と同じ）。転送は付いて行かない指定', async () => {
  const text = goodCsv(), {files, dir, calls} = await run([...login, res(search), res(ok), res(sjis(text))]);
  try {
    assert.equal(readFileSync(join(dir, '09.csv'), 'utf8'), text);
    assert.equal(files[0].sha256, createHash('sha256').update(text).digest('hex'));
    assert.equal(files[0].rows, 288);
    assert.ok(existsSync(join(dir, 'source.json')));
    assert.ok(calls.every(c => c.init.redirect === 'manual' && c.url.startsWith('https://')));
    assert.equal(calls[2].init.headers['User-Agent'], 'powerflow-site research (local)');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
test('連系線の取得：転送・500・形式違いの CSV はログインからやり直して1回だけ再試行し、それでもだめなら失敗（保存しない）', async () => {
  const twice = bad => [...login, res(search), res(ok), bad, ...login, res(search), res(ok), bad];
  await assert.rejects(run(twice(() => new Response(null, {status: 302, headers: {location: 'https://elsewhere.test/'}}))), /redirected/);
  await assert.rejects(run(twice(res('', 500))), /HTTP 500/);
  await assert.rejects(run(twice(res(sjis(goodCsv(i => i === 50 ? tieTime(51) : tieTime(i)))))), /out of order/);
  await assert.rejects(run(twice(res('<html>error</html>'))), /download failed/);
});
test('連系線の取得：1回目が失敗しても再試行で正常なら保存する。要求の回数は線ごとに最大2回', async () => {
  const text = goodCsv(), {dir, calls} = await run([...login, res(search), res(ok), res('', 503), ...login, res(search), res(ok), res(sjis(text))]);
  try { assert.equal(readFileSync(join(dir, '09.csv'), 'utf8'), text); assert.equal(calls.length, 10); }
  finally { rmSync(dir, {recursive: true, force: true}); }
});
test('連系線の取得：ログインで受けた Cookie を後の要求に付け、再試行では新しい session で古い Cookie を送らない', async () => {
  const text = goodCsv(), withCookie = (c, body = '<html>') => () => new Response(body, {status: 200, headers: {'set-cookie': c}});
  const {dir, calls} = await run([withCookie('S=one'), res('<html>'), res(search), res(ok), res('', 503), withCookie('S=two'), res('<html>'), res(search), res(ok), res(sjis(text))]);
  try {
    assert.equal(calls[2].init.headers.Cookie, 'S=one');
    assert.equal(calls[5].init.headers.Cookie, undefined, '再試行のログインは Cookie なしで始める');
    assert.equal(calls[8].init.headers.Cookie, 'S=two');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});

// 2026-12-06 案E（オーナー指示「案Eで進めて」）：更新日時（検索の updDaytime）が前回と同じで前回の値がある線は、CSV の作成・ダウンロードを省く
import {writeFileSync} from 'node:fs';
import {canSkip, previousFor} from '../scripts/fetch-occto-tie.mjs';
import {refetchTieDates, tieFetchArgs} from '../scripts/update-ties.mjs';
const runWith = async (list, {codes = ['09'], previous = null, prevSource = null} = {}) => { const dir = mkdtempSync(join(tmpdir(), 'tie-')), f = fake(list), logs = [];
  if (prevSource) writeFileSync(join(dir, 'source.json'), JSON.stringify({files: prevSource}));
  const files = await fetchOcctoTie({date: '2026-11-02', codes, dir, fetchImpl: f.fetchImpl, wait: async () => {}, log: (...a) => logs.push(a.join(' ')), previous}); return {files, dir, calls: f.calls, logs}; };
test('更新日時が前回と同じで前回の値がある線は、検索だけで CSV を作らせず、確認した時刻だけを記録する（前回の取得記録は残す）', async () => {
  const old = {code: '09', name: '本四連系線', url: 'x', retrievedAt: '2026-11-03T00:00:00Z', updated: 'u', sha256: 'abc', rows: 288};
  const {files, dir, calls, logs} = await runWith([...login, res(search)], {previous: {'09': {updated: 'u', hasLine: true}}, prevSource: [old]});
  try {
    assert.equal(calls.length, 3, 'ログイン2回と検索だけ（ok・ダウンロードは送らない）');
    assert.equal(existsSync(join(dir, '09.csv')), false);
    const saved = JSON.parse(readFileSync(join(dir, 'source.json'), 'utf8')).files;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].sha256, 'abc'); assert.equal(saved[0].retrievedAt, '2026-11-03T00:00:00Z', '前回の取得時刻は書き換えない');
    assert.equal(saved[0].unchanged, true); assert.match(saved[0].checkedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    assert.equal(files[0].unchanged, true);
    assert.ok(logs.some(l => l.includes('省略 1')), '省いた件数をログに出す');
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
test('省かない場合：更新日時が違う・前回の値がない・previous なし（今日・前日）・関西フェンス（15）は毎回 CSV を取る', async () => {
  for (const [previous, codes] of [[{'09': {updated: 'old', hasLine: true}}, ['09']], [{'09': {updated: 'u', hasLine: false}}, ['09']], [null, ['09']], [{'15': {updated: 'u', hasLine: true}}, ['15']]]) {
    const text = goodCsv(), {files, dir, calls} = await runWith([...login, res(search), res(ok), res(sjis(text))], {previous, codes});
    try { assert.equal(calls.length, 5); assert.equal(files[0].unchanged, undefined); assert.equal(files[0].checkedAt, files[0].retrievedAt); assert.ok(existsSync(join(dir, codes[0] + '.csv'))); }
    finally { rmSync(dir, {recursive: true, force: true}); }
  }
  assert.equal(canSkip({'09': {updated: '', hasLine: true}}, '09', ''), false, '更新日時が空なら省かない');
});
test('previousFor：前回のその日の sourceUpdated と、その線（tie-<コード>-）の値があるかから作る', () => {
  const day = {sourceUpdated: {'01': 'a', '10': 'b', '09': 'c'}, actual: {lines: [{id: 'tie-01-北本直流幹線'}, {id: 'tie-04-三重東近江線'}, {id: 'tie-09-本四連系線'}]}, capacities: [{id: 'tie-cap-01-北本直流幹線-f'}]};
  assert.deepEqual(previousFor(day), {'01': {updated: 'a', hasLine: true}, '10': {updated: 'b', hasLine: false}, '09': {updated: 'c', hasLine: false}}, '線の値と運用容量の両方があるときだけ');
  assert.deepEqual(previousFor(undefined), {});
});
test('update-ties：古い2日は確かめた時刻（checkedAt、なければ retrievedAt）が古い順。古い日だけ --skip-unchanged を付ける', () => {
  const now = new Date('2026-12-06T03:00:00Z');
  const window = Array.from({length: 28}, (_, i) => new Date(now.getTime() + 9 * 3600000 - (i + 2) * 86400000).toISOString().slice(0, 10));
  const prevDays = window.map((date, i) => ({date, retrievedAt: '2026-12-01T00:00:00Z', checkedAt: `2026-12-06T00:${String(59 - i).padStart(2, '0')}:00Z`}));
  prevDays[5].checkedAt = '2026-12-02T00:00:00Z'; prevDays[9] = {date: prevDays[9].date, retrievedAt: '2026-12-03T00:00:00Z'};
  assert.deepEqual(refetchTieDates(now, prevDays), [window[5], window[9]], '省いた日も checkedAt が進むので、順番が回る');
  assert.deepEqual(refetchTieDates(now, prevDays.filter((_, i) => i !== 20)), [window[20], window[5]], '前回分にない日が先');
  assert.deepEqual(tieFetchArgs('2026-12-01', true).slice(-1), ['--skip-unchanged']);
  assert.ok(!tieFetchArgs('2026-12-05', false).includes('--skip-unchanged'));
});
// 1項目だけの誤りでほかの項目を止めない（2026-12-31 保留177-D）
test('連系線の取得：OCCTO が1項目だけ誤り・形違いなら、その項目を飛ばしてほかを続ける。通信の失敗と全項目の失敗は失敗', async () => {
  const text = goodCsv(), good = [res(search), res(ok), res(sjis(text))], ng = res(JSON.stringify({root: {errMessage: [{msgId: 'X'}]}}));
  for (const bad of [ng, res('<html>'), res('null'), res(JSON.stringify({root: {bizRoot: null}}))]) {
    const {files, dir} = await run([...login, bad, ...login, bad, ...good], ['08', '09']);
    try { assert.deepEqual(files.map(f => f.code), ['09']); assert.ok(existsSync(join(dir, '09.csv')) && !existsSync(join(dir, '08.csv'))); } finally { rmSync(dir, {recursive: true, force: true}); }
  }
  await assert.rejects(run([...login, ng, ...login, ng, ...login, ng, ...login, ng], ['08', '09']), /08 search/);
  await assert.rejects(run([...login, res('', 500), ...login, res('', 500)], ['08', '09']), /HTTP 500/);
});
