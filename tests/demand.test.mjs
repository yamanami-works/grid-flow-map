// 9エリアの需要の読み取り・検証・合わせ方（scripts/demand.mjs・fetch-demand.mjs）。2026-12-30 保留172
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {unzipSingle, parseDemandCsv, nineAreas, validateDemand, mergeDays, tidyAreas, document, stringify, KEEP_DAYS, DEMAND_AREAS} from '../scripts/demand.mjs';
import {targetDays, run} from '../scripts/fetch-demand.mjs';
import {warn} from '../scripts/fetch-nra-status.mjs';
import {demandAt, demandStale, demandLines, demandView, isDemand, chartPath, niceScale, DEMAND_KEYS} from '../src/demand.ts';
import {AREAS} from '../src/schematic-layout.ts';
import {settledIndex} from '../src/occto-time.ts';

// 見出しは Shift_JIS。「当日実績(５分間隔値)(万kW)」のバイト列（手元で書き出したもの）
const HEAD = Buffer.from('444154452c54494d452c939693fa8ec090d128825495aa8ad48a75926c2928969c6b5729', 'hex');
const hhmm = i => String(Math.floor(i / 12)).padStart(2, '0') + ':' + String(i % 12 * 5).padStart(2, '0');
const csv = (date, value, head = HEAD) => Buffer.concat([Buffer.from('2026/12/02 23:57 UPDATE\r\n\r\n'), head, Buffer.from('\r\n' + Array.from({length: 288}, (_, i) => `${date.replaceAll('-', '/')},${hhmm(i)},${value(i)},0`).join('\r\n') + '\r\n')]);
const zip = (data, {files = 1, full = data.length} = {}) => {
  const c = deflateRawSync(data), local = Buffer.alloc(31), dir = Buffer.alloc(47), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt16LE(1, 26); local.write('a', 30);
  dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(8, 10); dir.writeUInt32LE(c.length, 20); dir.writeUInt32LE(full, 24); dir.writeUInt16LE(1, 28); dir.write('a', 46);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files, 8); end.writeUInt16LE(files, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(local.length + c.length, 16);
  return Buffer.concat([local, c, dir, end]);
};
const day = (date, n = 48, at = '2026-12-30T10:00:00+09:00') => ({date, retrievedAt: at, sha256: {all: 'a'.repeat(64), okinawa: 'b'.repeat(64)}, values: Array.from({length: 48}, (_, i) => i < n ? 9000 : null)});

const KEYS = DEMAND_AREAS.map(([k]) => k), DAY_MS = 86400000;
/** 9エリアの和が day() の 9000 と合う、エリア別の値 */
const areas = (n = 48, at = '2026-12-30T10:00:00+09:00') => Object.fromEntries(KEYS.map(k => [k, {retrievedAt: at, sha256: 'c'.repeat(64), values: Array.from({length: 48}, (_, i) => i < n ? 1000 : null)}]));
const withAreas = (date, n, at) => ({...day(date, n, at), areas: areas(n, at)});

test('CSV：5分間隔の288個を読む。0・空欄・「-」は欠測（null）で、0 にしない', () => {
  const v = parseDemandCsv(csv('2026-12-01', i => i === 1 ? 0 : i === 2 ? '' : i === 3 ? '-' : 8900), '2026-12-01');
  assert.equal(v.length, 288); assert.deepEqual(v.slice(0, 5), [8900, null, null, null, 8900]);
});
test('CSV：見出し・日付・行数・数値が違えば失敗', () => {
  assert.throws(() => parseDemandCsv(csv('2026-12-01', () => 1, Buffer.from('DATE,TIME,x')), '2026-12-01'), /見出し/);
  assert.throws(() => parseDemandCsv(csv('2026-12-01', () => 1), '2026-12-02'), /日付/);
  assert.throws(() => parseDemandCsv(csv('2026-12-01', () => 'abc'), '2026-12-01'), /数値/);
  assert.throws(() => parseDemandCsv(Buffer.concat([HEAD, Buffer.from('\r\n2026/12/01,00:00,1,0')]), '2026-12-01'), /288/);
});
test('CSV：日付が 2027/1/1・時刻が 0:00 のエリアも読む。別の日・別の時刻は失敗のまま', () => {
  const loose = (date, from = 0) => Buffer.concat([HEAD, Buffer.from('\r\n' + Array.from({length: 288}, (_, i) => `${date},${Math.floor((i + from) / 12)}:${String((i + from) % 12 * 5).padStart(2, '0')},397,0,50`).join('\r\n'))]);
  assert.equal(parseDemandCsv(loose('2027/1/1'), '2027-01-01')[287], 397); assert.equal(parseDemandCsv(loose('2027/01/01'), '2027-01-01')[0], 397);
  for (const [b, d] of [[loose('2027/1/1'), '2027-01-11'], [loose('2027/1/11'), '2027-01-01'], [loose('2027/1/1', 1), '2027-01-01'], [loose('27/1/1'), '2027-01-01'], [loose('x'), '2027-01-01']]) assert.throws(() => parseDemandCsv(b, d), /日付/);
});
test('ZIP：1つのファイルだけを上限付きで展開する。複数・大きすぎ・途中切れは失敗', () => {
  const data = Buffer.from('x'.repeat(5000)); assert.deepEqual(unzipSingle(zip(data)), data); assert.deepEqual(unzipSingle(Buffer.from('DATE')), Buffer.from('DATE'));
  assert.throws(() => unzipSingle(zip(data, {files: 2})), /1つでない/); assert.throws(() => unzipSingle(zip(data), 1000), /大きすぎる/);
  assert.throws(() => unzipSingle(zip(data, {full: 10}), 1000), '見出しの大きさが偽りでも上限で止まる'); assert.throws(() => unzipSingle(zip(data).subarray(0, 20)));
});
test('9エリア＝エリア計−沖縄（毎時0分・30分）。どちらかが欠測なら null、ありえない値は失敗', () => {
  const all = Array(288).fill(10661), oki = Array(288).fill(91); all[6] = null; oki[12] = null;
  assert.deepEqual(nineAreas(all, oki).slice(0, 4), [10570, null, null, 10570]);
  assert.throws(() => nineAreas(Array(288).fill(500), oki), /ありえない/); assert.throws(() => nineAreas(Array(288).fill(30000), oki), /ありえない/);
});
test('日ごとに合わせる：値の数が多い方を残し、同じなら新しい方。31日を超えた古い日は外す', () => {
  const m = mergeDays([day('2026-12-01', 48)], [day('2026-12-01', 10, '2026-12-30T11:00:00+09:00'), day('2026-12-02', 5)], [day('2026-12-02', 5, '2026-12-30T12:00:00+09:00')]);
  assert.deepEqual(m.map(x => [x.date, x.values.filter(v => v).length, x.retrievedAt.slice(11, 13)]), [['2026-12-01', 48, '10'], ['2026-12-02', 5, '12']]);
  const many = mergeDays(Array.from({length: 40}, (_, i) => day(new Date(Date.UTC(2026, 10, 1 + i)).toISOString().slice(0, 10)))); assert.equal(many.length, KEEP_DAYS); assert.equal(many.at(-1).date, '2026-12-10');
});
test('取る日：今日と、前日か欠けた過去日（日ごとない日・途中までの日・エリア別のない日）のどちらか1日（30分ごとに替わる）', () => {
  const now = new Date('2026-12-30T01:00:00Z'), have = Array.from({length: 31}, (_, i) => withAreas(new Date(Date.UTC(2026, 11, 30 - i)).toISOString().slice(0, 10))), slot = k => new Date(now.getTime() + k * 1800000), past = (list, n = 6) => Array.from({length: n}, (_, k) => targetDays(list, slot(k))[1]);
  assert.deepEqual(targetDays(have, now), ['2026-12-30'], '前日が日付が変わった後にそろっていれば、今日だけ');
  for (const y of [withAreas('2026-12-29', 48, '2026-12-29T23:50:00+09:00'), day('2026-12-29', 48, '2026-12-29T23:50:00+09:00')]) assert.deepEqual(past([...have.filter(d => d.date !== '2026-12-29' && d.date !== '2026-12-10'), y]), Array(6).fill('2026-12-29'), '日付が変わってからまだ取っていない前日が先');
  const partly = [...have.filter(d => !['2026-12-29', '2026-12-10', '2026-12-05'].includes(d.date)), withAreas('2026-12-29', 40)], turn = past(partly, 8);
  assert.equal(turn.filter(d => d === '2026-12-29').length, 4, '取っても欠測が残る前日は、過去日と交互'); assert.deepEqual([...new Set(turn)].sort(), ['2026-12-05', '2026-12-10', '2026-12-29'], '過去日も順に全部回る');
  const lack = have.filter(d => d.date !== '2026-12-10').map(d => d.date === '2026-12-11' ? withAreas(d.date, 28, '2026-12-29T10:00:00+09:00') : d.date === '2026-12-12' ? day(d.date, 48, '2026-12-29T10:00:00+09:00') : d);
  assert.deepEqual(past([...have.filter(d => d.date !== '2026-12-11'), withAreas('2026-12-11', 28)]), Array(6).fill(undefined), '今日もう取った、公表に欠けのある過去日は、その日は取り直さない');
  for (const areas of [undefined, {...withAreas('x').areas, tokyo: undefined}]) assert.deepEqual(past([...have.filter(d => d.date !== '2026-12-11'), {...day('2026-12-11'), areas}]), Array(6).fill(undefined), '和が合わない・1エリアだけ値がない過去日も、その日は取り直さない');
  assert.deepEqual(past(lack, 3).sort(), ['2026-12-10', '2026-12-11', '2026-12-12']); assert.deepEqual(targetDays(lack, now, 30), ['2026-12-30', '2026-12-29', '2026-12-12', '2026-12-11', '2026-12-10'], '--fill は欠けた日の全部');
  assert.equal(targetDays([], new Date('2026-12-29T15:10:00Z'))[0], '2026-12-30', '日本時間の日付');
});
test('エリア別：合計とは別に合わせる。取り直しに失敗したエリアは前回分、値が減る取り直しでは置き換えない', () => {
  const at = h => `2026-12-30T${h}:00:00+09:00`, one = {...day('2026-12-30', 21, at(11)), areas: {tokyo: areas(21, at(11)).tokyo, kansai: areas(5, at(11)).kansai}};
  const [m] = mergeDays([withAreas('2026-12-30', 20, at(10))], [one]);
  assert.equal(m.values.filter(v => v).length, 21); assert.deepEqual(['tokyo', 'kansai', 'kyushu'].map(k => [m.areas[k].values.filter(v => v).length, m.areas[k].retrievedAt.slice(11, 13)]), [[21, '11'], [20, '10'], [20, '10']]);
  assert.equal(Object.keys(mergeDays([withAreas('2026-12-30', 20, at(10))], [day('2026-12-30', 21, at(11))])[0].areas).length, 9, '合計だけの取り直しでエリア別を消さない');
  assert.ok(!('areas' in mergeDays([day('2026-12-30')])[0]));
});
test('エリア別：形の違うエリアはそのエリアだけ、和が合計と合わない日は全エリアを外す。例外にせず、合計は残す', () => {
  const good = withAreas('2026-12-30', 40), put = (k, a) => ({...good, areas: {...good.areas, [k]: {...good.areas[k], ...a}}}), check = x => { const out = []; return [tidyAreas(x, m => out.push(m)), out]; };
  assert.deepEqual(check(good), [good, []]);
  for (const a of [{values: [1]}, {values: Array(48).fill(0)}, {values: Array(48).fill('1000')}, {values: Array(48).fill(10000)}, {values: Array(48).fill(null)}, {retrievedAt: '<img>'}, {retrievedAt: ['2026-12-30T10:00:00+09:00']}, {sha256: 'x'}]) {
    const [d, out] = check(put('tokyo', a)); assert.deepEqual(Object.keys(d.areas).length, 8); assert.ok(!d.areas.tokyo); assert.equal(out.length, 1); assert.deepEqual(d.values, good.values);
  }
  const off = good.areas.tokyo.values.with(3, 1001), [d, out] = check(put('tokyo', {values: off})); assert.ok(!('areas' in d)); assert.match(out.join(), /和が9エリア計と合わない.*1時30分/); assert.deepEqual(d.values, good.values);
  assert.equal(Object.keys(check(put('tokyo', {values: off.with(3, null)}))[0].areas).length, 9, 'そろわない時刻は比べない');
  for (const bad of [null, 'x', [], {__proto__: {tokyo: good.areas.tokyo}}, {other: good.areas.tokyo}]) assert.ok(!('areas' in tidyAreas({...good, areas: bad})));
  const saved = document([put('tokyo', {extra: 'x', values: off}), {...put('tokyo', {extra: 'x'}), date: '2026-12-31'}]); assert.ok(!('areas' in saved.days[0])); assert.deepEqual(saved.days[1].areas, good.areas, '決めた項目だけを書く');
  validateDemand({...saved, days: [{...good, areas: 'x'}]}); // エリア別の誤りでは、読み戻しと配置を止めない
});
/** OCCTO の代わり。area(code, date, n回目の要求) が返す値の CSV を返す。code '00' はエリア計 */
function fakeOccto(value) {
  const log = []; let wanted = null;
  return {log, fetchImpl: async (u, o) => {
    const p = new URLSearchParams(String(o?.body ?? '')), date = (p.get('spcDay') ?? '').replaceAll('/', '-'), code = String(u).includes('CC01S011C') ? p.get('tgtAreaHdn') : '00', sub = p.get('fwExtention.actionSubType'); log.push(`${date} ${code} ${sub}`);
    if (sub === 'download') { wanted = value(code, date); if (wanted instanceof Error) throw wanted; return new Response(csv(date, i => wanted)); }
    if (sub) return new Response(JSON.stringify({root: {bizRoot: {header: Object.fromEntries(['spcDayHdn', 'searchReqHdn', 'downloadKey', 'requestToken'].map(k => [k, {value: 'x'}]))}}}));
    return new Response('ok');
  }};
}
const NINE = code => code === '00' ? 9080 : code === '10' ? 80 : 1000;
async function tryRun(value, {now = '2027-01-02T01:00:00Z', days = null, ...opt} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'demand-')), file = join(dir, 'demand.json'), occto = fakeOccto(value), out = [], {writeFileSync} = await import('node:fs');
  try { if (days) writeFileSync(file, stringify(document(days))); await run({file, fetchImpl: occto.fetchImpl, wait: async () => {}, now: new Date(now), log: m => out.push(m), ...opt}); return {days: existsSync(file) ? validateDemand(JSON.parse(readFileSync(file, 'utf8'))).days : [], log: occto.log, out}; }
  finally { rmSync(dir, {recursive: true}); }
}
test('取得：全部の日の合計が先、エリア別が後。1回の要求は、今日だけなら26、もう1日あっても49まで', async () => {
  const r = await tryRun(NINE); assert.deepEqual(r.days.map(d => [d.date, d.values[0], Object.keys(d.areas).length]), [['2027-01-01', 9000, 9], ['2027-01-02', 9000, 9]]); assert.equal(r.log.length, 49);
  const order = r.log.filter(l => l.endsWith('download')).map(l => l.slice(0, 13)); assert.deepEqual(order.slice(0, 5), ['2027-01-02 00', '2027-01-02 10', '2027-01-01 00', '2027-01-01 10', '2027-01-02 01']); assert.equal(order.length, 22);
  const done = Array.from({length: 31}, (_, i) => withAreas(new Date(Date.parse('2027-01-01') - i * DAY_MS).toISOString().slice(0, 10), 48, '2027-01-02T00:30:00+09:00')).reverse();
  assert.equal((await tryRun(NINE, {days: done})).log.length, 26);
});
test('取得：1つのエリアの失敗でほかを止めない。2つ続けて失敗したらやめ、取れたエリアと合計は残す', async () => {
  const miss = code => code === '03' ? Error('つながらない') : NINE(code), a = await tryRun(miss); assert.deepEqual(a.days.map(d => [d.values[0], Object.keys(d.areas).length, 'tokyo' in d.areas]), [[9000, 8, false], [9000, 8, false]]);
  const b = await tryRun(code => code >= '03' && code < '10' ? Error('つながらない') : NINE(code)); assert.deepEqual(b.days.map(d => [d.date, d.values[0], Object.keys(d.areas ?? {})]), [['2027-01-01', 9000, []], ['2027-01-02', 9000, ['hokkaido', 'tohoku']]]); assert.ok(b.log.filter(l => l.includes('download')).length <= 8);
  const c = await tryRun(code => code === '03' ? 1001 : NINE(code)); assert.ok(c.days.every(d => d.values[0] === 9000 && !d.areas)); assert.equal(c.out.filter(l => /和が9エリア計と合わない/.test(l)).length, 2);
});
test('取得：まだ公表されていないエリアは失敗に数えず、ログインもやり直さずに次へ進む（日付が変わった直後）', async () => {
  const r = await tryRun((code, date) => date === '2027-01-02' && ['01', '02', '03', '04'].includes(code) ? 0 : NINE(code)); assert.deepEqual(r.days.map(d => Object.keys(d.areas).length), [9, 5]); assert.equal(r.log.length, 49);
  const z = await tryRun((code, date) => date === '2027-01-02' ? 0 : NINE(code)); assert.deepEqual(z.days.map(d => [d.date, Object.keys(d.areas).length]), [['2027-01-01', 9]]); assert.equal(z.log.length, 31);
});
test('取得：時間の上限で打ち切っても、それまでに取れた合計とエリア別は残す', async () => {
  let n = 0; const r = await tryRun(NINE, {limitMs: 2000, wait: () => ++n > 20 ? new Promise(f => setTimeout(f, 300)) : Promise.resolve()});
  assert.ok(r.days.every(d => d.values[0] === 9000)); assert.ok(Object.keys(r.days.at(-1).areas).length < 9); assert.ok(r.out.some(l => /時間の上限で打ち切った/.test(l)));
});
test('取得に失敗しても例外にせず、前回分を残す。push（--restore-only）では OCCTO に要求しない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demand-')), file = join(dir, 'demand.json'); let calls = 0;
  try {
    const fetchImpl = async () => { calls++; throw Error('つながらない'); }, wait = async () => {}, log = () => {}; // テストの中で文を出すと、node:test の子プロセスとの通信に混ざってまれに失敗する
    await run({file, fetchImpl, wait, log}); assert.ok(!existsSync(file), '前回分も取得もなければ、空のファイルを作らない');
    const {writeFileSync} = await import('node:fs'), text = stringify(document([day('2026-12-01')])); writeFileSync(file, text);
    await run({file, fetchImpl, wait, log}); assert.equal(readFileSync(file, 'utf8'), text); assert.ok(calls > 0);
    calls = 0; await run({file, fetchImpl, wait, log, restoreOnly: true}); assert.equal(calls, 0); assert.equal(readFileSync(file, 'utf8'), text);
  } finally { rmSync(dir, {recursive: true}); }
});
test('読み戻した前回分が壊れていても、ログに Actions の命令の行を作れない。余分な項目は残さない。取得日時が読めなくても表示は止まらない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'demand-')), file = join(dir, 'demand.json'), before = process.env.GITHUB_ACTIONS, {createHash} = await import('node:crypto');
  const site = (body, catalog) => async u => new Response(String(u).includes('catalog') ? catalog ?? JSON.stringify({datasets: [{id: 'demand', url: './data/demand.json', sha256: createHash('sha256').update(body).digest('hex')}]}) : body);
  try {
    process.env.GITHUB_ACTIONS = 'true'; const evil = '\n::error::x\r::add-mask::y\n', good = document([day('2026-12-01')]);
    for (const fetchImpl of [site('', evil), site(evil), site(JSON.stringify({...good, days: [{...good.days[0], date: '2026-12-01' + evil}]}))]) {
      const out = []; await run({file, base: 'https://example.test/', restoreOnly: true, fetchImpl, log: m => out.push(m)});
      const lines = out.join('\n').split(/[\r\n]/).filter(l => l.includes('::')); assert.equal(lines.length, 1); assert.match(lines[0], /^::warning::需要の前回分を読み戻せない：(?!.*::)/); assert.ok(!existsSync(file));
    }
    await run({file, base: 'https://example.test/', restoreOnly: true, log: () => {}, fetchImpl: site(JSON.stringify({...good, days: [{...good.days[0], extra: 'x', sha256: {...good.days[0].sha256, extra: 'x'}}]}))}); assert.equal(readFileSync(file, 'utf8'), stringify(good));
    for (const retrievedAt of ['x', '+275760-09-13T00:00:00Z']) assert.match(demandLines({...good, days: [{...good.days[0], retrievedAt}]}, '2026-12-01', 0).join(), /取得日時：未確認/);
    assert.doesNotMatch(demandLines(good, '2026-11-01', 0).join(), /取得日時/, 'その日のデータがなければ行を出さない');
    for (const bad of [{date: ['2026-12-01']}, {retrievedAt: [good.days[0].retrievedAt]}, {sha256: {...good.days[0].sha256, all: [good.days[0].sha256.all]}}]) assert.throws(() => validateDemand({...good, days: [{...good.days[0], ...bad}]}), /文字列でない/);
    // 原子力・発電所の取得と共通の警告の1行
    const line = m => { const out = []; warn(m, x => out.push(x)); return out.join('\n'); };
    assert.equal(line('A' + evil), '::warning::A%0A：：error：：x%0D：：add-mask：：y%0A'); delete process.env.GITHUB_ACTIONS; assert.match(line('A' + evil), /^注意：A[^\r\n]*$/);
  } finally { if (before === undefined) delete process.env.GITHUB_ACTIONS; else process.env.GITHUB_ACTIONS = before; rmSync(dir, {recursive: true}); }
});
test('配信データ public/data/demand.json は検証を通る', () => {
  const d = validateDemand(JSON.parse(readFileSync('public/data/demand.json', 'utf8')));
  assert.equal(d.unit, '万kW'); assert.throws(() => validateDemand({...d, days: [{...d.days[0], values: [0, ...d.days[0].values.slice(1)]}]}), /値/, '0 は入れない');
});
test('画面：合計と9エリアを決まった順で渡す。エリア別がない・形が違うときは、そこだけ未確認で、合計は出す', () => {
  assert.deepEqual(DEMAND_KEYS.map(([k]) => k), ['total', ...KEYS]); assert.deepEqual(DEMAND_KEYS.slice(1).map(([, n]) => n).sort(), AREAS.map(a => a.name).sort(), '名前は模式図のエリアと同じ');
  const d = document([withAreas('2026-12-30', 21)]), v = demandView(d, '2026-12-30', 20); assert.deepEqual(v.items.map(x => x.value), [9000, ...Array(9).fill(1000)]); assert.equal(v.items[3].name, '東京'); assert.match(v.items[3].lines.join(), /^東京エリアの需要です.*取得日時：2026\/12\/30 10:00/); assert.equal(v.items[3].values.length, 48);
  for (const bad of [undefined, null, 'x', {tokyo: null}, {tokyo: {retrievedAt: 'x', values: [1]}}, {tokyo: {retrievedAt: 1, values: Array(48).fill(1)}}, {tokyo: {retrievedAt: 'x', values: Array(48).fill('<b>')}}, {__proto__: {tokyo: d.days[0].areas.tokyo}}]) {
    const x = {...d, days: [{...d.days[0], areas: bad}]}; assert.ok(isDemand(x)); const w = demandView(x, '2026-12-30', 20).items; assert.equal(w[0].value, 9000); assert.equal(w[3].value, null); assert.equal(w[3].values.length, 48); assert.doesNotMatch(w[3].lines.join(), /取得日時/);
  }
  assert.ok(demandView(null, '2026-12-30', 0).items.every(x => x.value === null && x.values.length === 48));
});
test('グラフ：値のない時刻で線を切り、0 にしない。1点だけの値は点になる。縦軸はきりのよい目盛り', () => {
  const x = i => i, y = v => v; assert.equal(chartPath([1, 2, null, 4, null, 6, 7], x, y), 'M0.0 1.0L1.0 2.0M3.0 4.0h0M5.0 6.0L6.0 7.0'); assert.equal(chartPath([null, null], x, y), ''); assert.equal(chartPath([5], x, y), 'M0.0 5.0h0');
  for (const [lo, hi] of [[8142, 10109], [2510, 3480], [238, 299], [300, 300], [1, 9999], [299, 301]]) { const s = niceScale(lo, hi), n = (s.hi - s.lo) / s.step; assert.ok(s.lo <= lo && s.hi >= hi && s.hi > s.lo && Number.isInteger(s.step) && Number.isInteger(n) && n >= 1 && n <= 6, `${lo}-${hi}`); }
});
test('画面：ありえない大きさの値は未確認にする（桁外れの値でグラフの目盛りが終わらなくなるのを防ぐ）。範囲は保存時と同じ', () => {
  const one = (total, tokyo) => { const d = withAreas('2026-12-30'); d.values[20] = total; d.areas.tokyo.values[20] = tokyo; return d; };
  const show = d => { const v = demandView(document0([d]), '2026-12-30', 20); return [v.items[0].value, v.items[0].values[20], demandAt(document0([d]), '2026-12-30', 20), v.items.find(x => x.key === 'tokyo').value, v.items.find(x => x.key === 'tokyo').values[20]]; };
  const document0 = days => ({schemaVersion: 1, unit: '万kW', days});
  for (const v of [1e17, 1e308, -5, 0]) assert.deepEqual(show(one(v, v)), Array(5).fill(null), String(v));
  for (const [total, tokyo] of [[3000, 1], [20000, 9999]]) { assert.deepEqual(show(one(total, tokyo)), [total, total, total, tokyo, tokyo]); validateDemand(document([one(total, null)])); assert.equal(tidyAreas(one(null, tokyo)).areas.tokyo.values[20], tokyo); }
  for (const [total, tokyo] of [[2999, 0], [20001, 10000]]) { assert.deepEqual(show(one(total, tokyo)), Array(5).fill(null)); assert.throws(() => document([one(total, null)])); assert.equal(tidyAreas(one(null, tokyo)).areas.tokyo, undefined); }
  const huge = demandView(document0([{...withAreas('2026-12-30'), values: Array(48).fill(1e17)}]), '2026-12-30', 20).items[0]; assert.ok(huge.values.every(v => v === null));
  const mixed = document0([one(1e17, 1)]); mixed.days[0].values.fill(null, 21);
  assert.equal(settledIndex(20, [{values: Array(48).fill(1)}], demandView(mixed, '2026-12-30', 20).items[0].values), 19, '最新の値が範囲外なら、模式図は前の時刻で開く');
  for (const [minutes, stale] of [[120, false], [121, true]]) assert.equal(demandStale(mixed, Date.parse('2026-12-30T09:30:00+09:00') + minutes * 60000), stale, '範囲内の最新（9:30）から数える');
  assert.match(readFileSync('src/real.ts', 'utf8'), /settledIndex\(hourIndex,.*demandView\(demand,day,hourIndex\)\.items\[0\]\.values\)/, '時刻の選び方にも範囲を確かめた値を渡す');
  assert.equal(demandStale(document0([{...day('2026-12-30'), values: Array(48).fill(1e17)}]), Date.parse('2026-12-30T23:30:00+09:00')), true, '範囲外の値だけなら、更新が止まっている扱い');
});
test('画面：その時刻の値がなければ未確認（null）。更新停止は、値のある最新の時刻から120分', () => {
  const d = document([day('2026-12-29'), day('2026-12-30', 21)]); assert.ok(isDemand(d)); assert.ok(!isDemand({...d, days: [{...d.days[0], values: [1]}]}));
  assert.equal(demandAt(d, '2026-12-30', 20), 9000); assert.equal(demandAt(d, '2026-12-30', 21), null); assert.equal(demandAt(d, '2026-11-01', 0), null); assert.equal(demandAt(null, '2026-12-30', 0), null);
  const at = Date.parse('2026-12-30T10:00:00+09:00'); assert.equal(demandStale(d, at + 120 * 60000), false); assert.equal(demandStale(d, at + 121 * 60000), true);
  assert.match(demandLines(d, '2026-12-30', 20).join(), /沖縄を除く.*10:00 の5分間隔.*取得日時：2026\/12\/30 10:00/); assert.match(demandLines(d, '2026-12-30', 30).join(), /まだ公表されていないか/);
});
