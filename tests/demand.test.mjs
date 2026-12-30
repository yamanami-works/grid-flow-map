// 9エリアの需要の読み取り・検証・合わせ方（scripts/demand.mjs・fetch-demand.mjs）。2026-12-30 保留172
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, mkdtempSync, existsSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {deflateRawSync} from 'node:zlib';
import {unzipSingle, parseDemandCsv, nineAreas, validateDemand, mergeDays, document, stringify, KEEP_DAYS} from '../scripts/demand.mjs';
import {targetDays, run} from '../scripts/fetch-demand.mjs';
import {warn} from '../scripts/fetch-nra-status.mjs';
import {demandAt, demandStale, demandLines, isDemand} from '../src/demand.ts';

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
test('取る日：今日・前日と、欠けた過去日（日ごとない日と、途中までの日）を1日だけ（30分ごとに替わる）', () => {
  const now = new Date('2026-12-30T01:00:00Z'), have = Array.from({length: 31}, (_, i) => day(new Date(Date.UTC(2026, 11, 30 - i)).toISOString().slice(0, 10)));
  assert.deepEqual(targetDays(have, now), ['2026-12-30', '2026-12-29']);
  const lack = have.filter(d => d.date !== '2026-12-10').map(d => d.date === '2026-12-11' ? day(d.date, 28) : d), a = targetDays(lack, now), b = targetDays(lack, new Date(now.getTime() + 1800000));
  assert.equal(a.length, 3); assert.deepEqual([a[2], b[2]].sort(), ['2026-12-10', '2026-12-11']);
  assert.equal(targetDays([], new Date('2026-12-29T15:10:00Z'))[0], '2026-12-30', '日本時間の日付');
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
test('画面：その時刻の値がなければ未確認（null）。更新停止は、値のある最新の時刻から120分', () => {
  const d = document([day('2026-12-29'), day('2026-12-30', 21)]); assert.ok(isDemand(d)); assert.ok(!isDemand({...d, days: [{...d.days[0], values: [1]}]}));
  assert.equal(demandAt(d, '2026-12-30', 20), 9000); assert.equal(demandAt(d, '2026-12-30', 21), null); assert.equal(demandAt(d, '2026-11-01', 0), null); assert.equal(demandAt(null, '2026-12-30', 0), null);
  const at = Date.parse('2026-12-30T10:00:00+09:00'); assert.equal(demandStale(d, at + 120 * 60000), false); assert.equal(demandStale(d, at + 121 * 60000), true);
  assert.match(demandLines(d, '2026-12-30', 20).join(), /沖縄を除く.*10:00 の5分間隔.*取得日時：2026\/12\/30 10:00/); assert.match(demandLines(d, '2026-12-30', 30).join(), /まだ公表されていないか/);
});
