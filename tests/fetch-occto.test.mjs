// 2026-10-31 公開残件2：OCCTO 地内実績・運用容量の取得（scripts/fetch-occto.mjs、fetch-occto.ps1 の Node 版）の判定と要求。ネットワークは使わない
import test from 'node:test'; import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync} from 'node:fs'; import {tmpdir} from 'node:os'; import {join} from 'node:path';
import {judge, parseBody, sha256Upper, session, retryOnce, retryable, readLimited, MAX_BYTES, EMPTY_CAPACITY, areaFetcher, fetchOccto} from '../scripts/fetch-occto.mjs';

const ok = (rows = [{a: 1}], totalPage = '1') => ({root: {bizRoot: {table: {table1: {table1: {totalPage, rows}}}}}});
const err = (...ids) => ({root: {errMessage: ids.map(msgId => ({msgId}))}});

test('判定：正常な応答は ok', () => {
  assert.equal(judge(ok(), {kind: 'actual'}), 'ok');
  assert.equal(judge({root: {errMessage: [], bizRoot: ok().root.bizRoot}}, {kind: 'actual'}), 'ok', '誤りの配列が空なら誤りではない');
});
test('判定：運用容量の未公表（YA000010SW）は許すときだけ empty', () => {
  assert.equal(judge(err(EMPTY_CAPACITY), {kind: 'capacity', allowEmptyCapacity: true}), 'empty');
  assert.throws(() => judge(err(EMPTY_CAPACITY), {kind: 'capacity'}));
  assert.throws(() => judge(err(EMPTY_CAPACITY), {kind: 'actual', allowEmptyCapacity: true}), '実績では許さない');
  assert.throws(() => judge(err(EMPTY_CAPACITY, 'XX000001E'), {kind: 'capacity', allowEmptyCapacity: true}), 'ほかの誤りが混じれば失敗');
});
// 2026-12-22 東京：誤りなし・正常終了で、送電線の表だけ0件
const zero = ({table = {}, ...root} = {}) => ({root: {returnCode: '0', errMessage: null, bizRoot: {table: {table1: {table1: {totalPage: '0', endIndex: '0', ...table}}}}, ...root}});
test('判定：誤りなしで送電線の運用容量が0件と明示された応答も、許すときだけ empty（形が違えば失敗のまま）', () => {
  const cap = {kind: 'capacity', allowEmptyCapacity: true};
  assert.equal(judge(zero(), cap), 'empty');
  assert.equal(judge(zero({errMessage: []}), cap), 'empty');
  assert.equal(judge(zero({table: {rows: []}}), cap), 'empty');
  assert.throws(() => judge(zero(), {kind: 'capacity'}), '許可なし');
  assert.throws(() => judge(zero(), {kind: 'actual', allowEmptyCapacity: true}), '実績では許さない');
  for (const [why, data] of [['returnCode が 0 以外', zero({returnCode: '1'})], ['returnCode なし', zero({returnCode: undefined})], ['totalPage が 1 で行なし', zero({table: {totalPage: '1'}})],
    ['endIndex が 0 以外', zero({table: {endIndex: '90'}})], ['表なし', zero({bizRoot: {}})], ['ほかの誤り', zero({errMessage: [{msgId: 'XX000001E'}]})]]) assert.throws(() => judge(data, cap), why);
});
test('判定：ほかの誤り・複数ページ・行なし・形の違う応答は失敗', () => {
  assert.throws(() => judge(err('XX000001E'), {kind: 'actual'}));
  assert.throws(() => judge(ok([{a: 1}], '2'), {kind: 'actual'}));
  assert.throws(() => judge(ok([]), {kind: 'actual'}));
  assert.throws(() => judge({}, {kind: 'actual'}));
});
test('応答の読み取り：BOM を外して読み、JSON でなければ失敗。sha256 はバイト列から大文字16進', () => {
  assert.deepEqual(parseBody(Buffer.from('\uFEFF{"a":1}')), {a: 1});
  assert.throws(() => parseBody(Buffer.from('<html>error</html>')), /not JSON/);
  assert.equal(sha256Upper(Buffer.from('abc')), 'BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD');
});

function fakeFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({url, init}); const r = responses.shift();
    return {status: r.status ?? 200, ok: (r.status ?? 200) < 300, headers: {getSetCookie: () => r.cookies ?? []}, arrayBuffer: async () => new TextEncoder().encode(r.body ?? '{}').buffer}; };
  return {fetchImpl, calls};
}
test('要求：Cookie を引き継ぎ（値の = を切らない）、転送・HTTP の誤り・HTTPS 以外は失敗', async () => {
  const {fetchImpl, calls} = fakeFetch([{cookies: ['JSESSIONID=abc==; Path=/; Secure', 'x=1']}, {body: '{"b":2}'}]);
  const request = session({fetchImpl, wait: async () => {}});
  await request('https://example.test/a');
  assert.equal((await request('https://example.test/b', {k: 'v'}, true)).toString(), '{"b":2}');
  assert.equal(calls[1].init.headers.Cookie, 'JSESSIONID=abc==; x=1');
  assert.equal(calls[1].init.headers['X-Requested-With'], 'XMLHttpRequest');
  assert.equal(calls[1].init.redirect, 'manual');
  assert.equal(calls[1].init.body, 'k=v');
  await assert.rejects(session({fetchImpl: fakeFetch([{status: 302}]).fetchImpl})('https://example.test/'), /redirected/);
  await assert.rejects(session({fetchImpl: fakeFetch([{status: 500}, {status: 500}]).fetchImpl, wait: async () => {}, log: () => {}})('https://example.test/'), /HTTP 500/);
  await assert.rejects(session({fetchImpl: fakeFetch([{}]).fetchImpl})('http://example.test/'), /HTTPS only/);
});
test('要求：getSetCookie がない Node では失敗し、要求の間をあける', async () => {
  const noCookie = async () => ({status: 200, ok: true, headers: {}, arrayBuffer: async () => new ArrayBuffer(0)});
  await assert.rejects(session({fetchImpl: noCookie})('https://example.test/'), /getSetCookie/);
  const waits = [], {fetchImpl} = fakeFetch([{}, {}]);
  const request = session({fetchImpl, wait: async ms => { waits.push(ms); }, intervalMs: 1000});
  await request('https://example.test/1'); await request('https://example.test/2');
  assert.equal(waits.length, 1); assert.ok(waits[0] > 900 && waits[0] <= 1000);
});
// 2026-10-31 公開残件3-A：再試行は接続の失敗と 5xx のときだけ、1回まで
const connErr = code => Object.assign(new TypeError('fetch failed'), {cause: {code}});
test('再試行：5xx と接続の失敗は1回だけ送り直し、4xx・ほかの誤りは送り直さない', async () => {
  const opts = {wait: async () => {}, log: () => {}};
  let n = 0; assert.equal((await retryOnce(async () => ({status: ++n === 1 ? 503 : 200}), opts)).status, 200); assert.equal(n, 2);
  n = 0; assert.equal((await retryOnce(async () => ({status: (++n, 500)}), opts)).status, 500); assert.equal(n, 2, '2回目の 5xx はそのまま返す');
  n = 0; assert.equal((await retryOnce(async () => ({status: (++n, 404)}), opts)).status, 404); assert.equal(n, 1);
  n = 0; assert.equal((await retryOnce(async () => { if (++n === 1) throw connErr('UND_ERR_CONNECT_TIMEOUT'); return {status: 200}; }, opts)).status, 200); assert.equal(n, 2);
  n = 0; await assert.rejects(retryOnce(async () => { ++n; throw connErr('ECONNRESET'); }, opts)); assert.equal(n, 2, '2回目の失敗はそのまま投げる');
  for (const e of [connErr('CERT_HAS_EXPIRED'), connErr('UNABLE_TO_VERIFY_LEAF_SIGNATURE'), Object.assign(new Error('timeout'), {name: 'TimeoutError'})]) {
    n = 0; await assert.rejects(retryOnce(async () => { ++n; throw e; }, opts)); assert.equal(n, 1, String(e.cause?.code ?? e.name)); assert.equal(retryable(e), false);
  }
});
test('再試行：session でも 5xx を1回だけ送り直し、待つ時間は再試行の間隔', async () => {
  const waits = [], {fetchImpl, calls} = fakeFetch([{status: 502}, {body: '{"ok":1}'}]);
  const request = session({fetchImpl, wait: async ms => { waits.push(ms); }, retryDelayMs: 5000, log: () => {}});
  assert.equal((await request('https://example.test/x')).toString(), '{"ok":1}');
  assert.equal(calls.length, 2); assert.deepEqual(waits, [5000]);
  await assert.rejects(session({fetchImpl: fakeFetch([{status: 302}, {}]).fetchImpl, wait: async () => {}, log: () => {}})('https://example.test/'), /redirected/, '転送は送り直さない');
});
// 2026-11-02 セキュリティレビュー E：応答の大きさの上限と、再試行を切る指定
test('要求：応答が大きさの上限を超えたら失敗（Content-Length で読まずに、なければ読みながら）', async () => {
  const big = new Uint8Array(2048);
  const withLength = async () => new Response(big, {status: 200, headers: {'content-length': '2048'}});
  await assert.rejects(session({fetchImpl: withLength, maxBytes: 1024})('https://example.test/'), /too large/);
  let cancelled = false;
  const streamed = async () => new Response(new ReadableStream({pull(c) { c.enqueue(new Uint8Array(512)); }, cancel() { cancelled = true; }}), {status: 200});
  await assert.rejects(session({fetchImpl: streamed, maxBytes: 1024})('https://example.test/'), /too large/);
  assert.ok(cancelled, '読むのをやめる');
  const small = async () => new Response('{"a":1}', {status: 200});
  assert.equal((await session({fetchImpl: small, maxBytes: 1024})('https://example.test/')).toString(), '{"a":1}');
  assert.equal((await readLimited(await small(), 7)).toString(), '{"a":1}', 'ちょうど上限は通る');
  await assert.rejects(readLimited({headers: {}, arrayBuffer: async () => new ArrayBuffer(9)}, 8), /too large/, 'body のない応答も長さで判定');
  assert.equal(MAX_BYTES, 5 * 1024 * 1024);
});
test('要求：retry:false なら 5xx を送り直さず失敗する', async () => {
  const {fetchImpl, calls} = fakeFetch([{status: 503}, {}]);
  await assert.rejects(session({fetchImpl, wait: async () => {}, retry: false})('https://example.test/'), /HTTP 503/);
  assert.equal(calls.length, 1);
});
// 2026-12-06 定期更新の短縮（オーナー指示「案Aで進めて」）：1地域の日付をまたいで1つのセッションで取る（areaFetcher）
const okBody = JSON.stringify(ok([{a: 1}]));
function fakeSessions({fail = () => false, onRequest = () => {}} = {}) {
  const calls = [], sessions = [];
  const makeSession = () => { const id = sessions.length; sessions.push(id);
    return async (url, body) => { const kind = url.includes('LOGIN') ? 'login' : body?.['fwExtention.pathInfo'] === 'MENU' ? 'form' : 'query';
      const c = {session: id, kind, code: url.match(/CB01S0\d0/)?.[0], date: body?.tgtNngp}; calls.push(c); onRequest(c);
      if (fail(c)) throw Error('fetch failed'); return Buffer.from(kind === 'query' ? okBody : '<html></html>'); }; };
  return {calls, sessions, makeSession};
}
const tmpDir = () => mkdtempSync(join(tmpdir(), 'occto-test-'));
const brief = calls => calls.map(c => [c.session, c.kind, c.code ?? '', c.date ?? ''].join(' '));
test('areaFetcher：ログインは1回、画面は種類ごとに初回だけ。3日分は9要求で、ファイルと取得記録は日付ごと', async () => {
  const {calls, makeSession} = fakeSessions(), dir = tmpDir();
  const fetchDay = areaFetcher({area: '10', allowEmptyCapacity: true, makeSession, log: () => {}});
  for (const d of ['2026-12-06', '2026-12-05', '2026-11-20']) await fetchDay(d, join(dir, d));
  assert.deepEqual(brief(calls), ['0 login  ', '0 form CB01S020 ', '0 query CB01S020 2026/12/06', '0 form CB01S010 ', '0 query CB01S010 2026/12/06',
    '0 query CB01S020 2026/12/05', '0 query CB01S010 2026/12/05', '0 query CB01S020 2026/11/20', '0 query CB01S010 2026/11/20']);
  for (const d of ['2026-12-06', '2026-11-20']) for (const k of ['actual', 'capacity']) {
    assert.equal(readFileSync(join(dir, d, k + '.json'), 'utf8'), okBody);
    const src = JSON.parse(readFileSync(join(dir, d, k + '.json.source.json'), 'utf8'));
    assert.equal(src.date, d.replaceAll('-', '/')); assert.equal(src.area, '10'); assert.equal(src.sha256, sha256Upper(Buffer.from(okBody)));
  }
});
test('areaFetcher：失敗した日は再試行せず、次の日はセッションを作り直してログインから。作り直しの前に要求の間をあける', async () => {
  let t = 1000; const waits = [];
  const {calls, sessions, makeSession} = fakeSessions({fail: c => c.date === '2026/12/05' && c.code === 'CB01S020', onRequest: () => { t += 100; }});
  const fetchDay = areaFetcher({area: '10', makeSession, now: () => t, wait: async ms => { waits.push(ms); t += ms; }, intervalMs: 1000, log: () => {}}), dir = tmpDir();
  await fetchDay('2026-12-06', join(dir, 'a'));
  await assert.rejects(fetchDay('2026-12-05', join(dir, 'b')), /fetch failed/);
  await fetchDay('2026-11-20', join(dir, 'c'));
  assert.equal(sessions.length, 2);
  assert.deepEqual(brief(calls.slice(5)), ['0 query CB01S020 2026/12/05', '1 login  ', '1 form CB01S020 ', '1 query CB01S020 2026/11/20', '1 form CB01S010 ', '1 query CB01S010 2026/11/20']);
  assert.deepEqual(waits, [1000], '失敗の直後のログインの前に1秒');
});
test('areaFetcher：1日の期限を超えたら失敗し、次の日はログインから', async () => {
  let t = 0;
  const {calls, makeSession} = fakeSessions({onRequest: c => { if (c.date === '2026/12/05') t += 100000; }});
  const fetchDay = areaFetcher({area: '10', makeSession, now: () => t, wait: async ms => { t += ms; }, dayTimeoutMs: 90000, log: () => {}}), dir = tmpDir();
  await fetchDay('2026-12-06', join(dir, 'a'));
  t += 1;
  await assert.rejects(fetchDay('2026-12-05', join(dir, 'b')), /day timeout/);
  await fetchDay('2026-11-20', join(dir, 'c'));
  assert.equal(calls.filter(c => c.date === '2026/12/05').length, 1, '期限を超えた後は送らない');
  assert.equal(calls.filter(c => c.kind === 'login').length, 2);
  assert.throws(() => areaFetcher({area: '11'}), /area/);
  await assert.rejects(fetchDay('20261206'), /YYYY-MM-DD/);
});
test('fetchOccto（1日分・CLI）：要求の順序は ログイン→画面→検索→画面→検索 のまま', async () => {
  const {calls, makeSession} = fakeSessions(), dir = tmpDir();
  await fetchOccto({date: '2026-12-06', area: '10', out: dir, request: makeSession(), log: () => {}});
  assert.deepEqual(calls.map(c => c.kind + ' ' + (c.code ?? '')), ['login ', 'form CB01S020', 'query CB01S020', 'form CB01S010', 'query CB01S010']);
});
test('areaFetcher：初日の画面の取得で失敗しても、次の日はログイン→画面から始める', async () => {
  let failed = false;
  const {calls, makeSession} = fakeSessions({fail: c => c.kind === 'form' && c.code === 'CB01S010' && !failed && (failed = true)});
  const fetchDay = areaFetcher({area: '10', makeSession, wait: async () => {}, log: () => {}}), dir = tmpDir();
  await assert.rejects(fetchDay('2026-12-06', join(dir, 'a')), /fetch failed/);
  await fetchDay('2026-12-05', join(dir, 'b'));
  assert.deepEqual(brief(calls.slice(4)), ['1 login  ', '1 form CB01S020 ', '1 query CB01S020 2026/12/05', '1 form CB01S010 ', '1 query CB01S010 2026/12/05']);
});
