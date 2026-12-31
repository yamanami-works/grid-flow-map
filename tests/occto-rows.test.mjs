// OCCTO の表の行は、どの線でも消えたり戻ったりする（2026-12-31 オーナー指示、保留177-D。docs/RULES.md 5節「行の消失・復活」）
import test from 'node:test'; import assert from 'node:assert/strict'; import {readFileSync} from 'node:fs';
import {rowKey, usableRows, tidyDay, mergeDay, carryRows, rowsChange, publishedRows} from '../scripts/occto-rows.mjs';
import {settleDay, checkRegression} from '../scripts/occto-publication.mjs';
import {compareFlow} from '../scripts/validate-flows.mjs';
import {typicalDay} from '../scripts/flow-shape.mjs';
import {SPLIT_FLOWS} from '../scripts/flow-split.mjs';
import {kyushuSnapshot} from '../scripts/kyushu-flow.mjs';
import {tohokuSnapshot} from '../scripts/tohoku-flow.mjs';
const D = '2026-12-30', T1 = '2026-12-30T01:00:00.000Z', T2 = '2026-12-30T02:00:00.000Z', T3 = '2026-12-30T03:00:00.000Z';
const times = d => Array.from({length: 48}, (_, i) => `${d}T${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}:00`);
const row = (name, v, o = {}) => ({id: 'x-' + name, name, voltageKV: 500, from: '甲', to: '乙', note: '', values: Array.isArray(v) ? [...v, ...Array(48 - v.length).fill(null)] : Array(48).fill(v), ...o});
const day = (lines, retrievedAt = T1, date = D) => ({date, retrievedAt, actual: {times: times(date), lines}, capacities: []});
const log = () => { const out = []; return Object.assign(m => out.push(m), {out}); };
const names = d => d.actual.lines.map(l => l.name);

test('欠けた行だけ前回の公表値を残し、ほかの行は今回の値にする。取得時刻は最初のものを保ち、行が戻れば印は消える', () => {
  const w = log(), first = day([row('A', 1), row('B', 2), row('C', 3)]);
  const second = mergeDay('x', day([row('A', 10), row('C', 30)], T2), first, w);
  assert.deepEqual(names(second), ['A', 'C', 'B']); assert.deepEqual(second.actual.lines.map(l => l.values[0]), [10, 30, 2]);
  assert.equal(second.actual.lines[2].carriedFrom, T1); assert.ok(second.actual.lines.slice(0, 2).every(l => !('carriedFrom' in l)));
  assert.match(w.out[0], /今回の表にない行.*1行（B）/);
  const third = mergeDay('x', day([row('A', 11), row('C', 31)], T3), second, w); assert.equal(third.actual.lines[2].carriedFrom, T1, '最初の取得時刻のまま');
  const back = mergeDay('x', day([row('A', 12), row('B', 22), row('C', 32)], T3), third, w);
  assert.deepEqual(back.actual.lines.map(l => l.values[0]), [12, 22, 32]); assert.ok(!JSON.stringify(back).includes('carried'));
  for (const [a, b] of [[first, second], [second, third], [third, back]]) checkRegression({days: [a]}, [b]);
});
test('空欄になったコマだけ前回の値を残す。まだ公表のないコマは欠測のまま（0 で埋めない）', () => {
  const w = log(), first = day([row('A', [1, 2, 3]), row('B', [5, 6, 7])]);
  const next = mergeDay('x', day([row('A', [10, null, 30, 40]), row('B', [5, 6, 7, 8])], T2), first, w);
  assert.deepEqual(next.actual.lines[0].values.slice(0, 6), [10, 2, 30, 40, null, null]); assert.deepEqual(next.actual.lines[0].carriedCells, {1: T1}); assert.ok(!('carriedCells' in next.actual.lines[1]));
  const back = mergeDay('x', day([row('A', [10, 20, 30, 40]), row('B', [5, 6, 7, 8])], T3), next, w); assert.equal(back.actual.lines[0].values[1], 20); assert.ok(!('carriedCells' in back.actual.lines[0]));
  // 前の日になかった行・日は、なかったまま
  assert.equal(mergeDay('x', first, undefined, w), first); assert.deepEqual(names(mergeDay('x', day([row('A', 1)], T1, '2026-12-31'), undefined, w)), ['A']);
});
test('行の数か値のあるコマの数が前回の半分未満なら例外（その地域は前回分のまま）。残した行・コマは前回の数に入れない', () => {
  const w = log(), all = ['A', 'B', 'C', 'D'], first = day(all.map(n => row(n, 1)));
  assert.throws(() => mergeDay('x', day([row('A', 1)], T2), first, w), /半分未満/);
  assert.throws(() => mergeDay('x', day(all.map(n => row(n, [1, 1, 1])), T2), first, w), /半分未満/);
  assert.throws(() => mergeDay('x', day(all.map(n => row(n + '改', 1)), T2), first, w), /半分未満/, '全部の線名が変わった応答は、行の数が同じでも止める');
  assert.throws(() => mergeDay('x', day(all.map(n => row(n, 1, {to: '丙'})), T2), first, w), /半分未満/);
  const two = mergeDay('x', day([row('A', 1), row('B', 1)], T2), first, w); assert.equal(two.actual.lines.length, 4);
  const one = mergeDay('x', day([row('A', 1)], T3), two, w); assert.equal(one.actual.lines.length, 4); assert.equal(one.actual.lines.filter(l => l.carriedFrom).length, 3);
});
test('全角半角・空白の違いと、起点・終点の入れ替わりは同じ行。入れ替わりは符号をそろえて残す。別の名前はつながない', () => {
  assert.equal(rowKey(row('Ａ　線')), rowKey(row('A線'))); assert.equal(rowKey(row('A', 1, {from: '乙', to: '甲'})), rowKey(row('A'))); assert.notEqual(rowKey(row('A')), rowKey(row('A2'))); assert.notEqual(rowKey(row('A')), rowKey(row('A', 1, {voltageKV: 220})));
  const w = log(), first = day([row('A', [100, 200]), row('B', [1, 1])]);
  const turned = mergeDay('x', day([row('A', [-100], {from: '乙', to: '甲'}), row('B', [1, 1])], T2), first, w);
  assert.equal(turned.actual.lines.length, 2); assert.deepEqual(turned.actual.lines[0].values.slice(0, 2), [-100, -200]); checkRegression({days: [first]}, [turned]);
  const renamed = mergeDay('x', day([row('A改', 1), row('B', 1)], T2), first, w); assert.deepEqual(names(renamed), ['A改', 'B', 'A']);
  // 検証④：入れ替わった行を「符号の反転」と数えない。ほんとうの反転は今までどおり失敗
  const p = {days: [day([row('A', 100), row('B', 50)])]};
  assert.deepEqual(compareFlow('x', p, {days: [day([row('A', -101, {from: '乙', to: '甲'}), row('B', 50)])]}).errors, []);
  assert.match(compareFlow('x', p, {days: [day([row('A', -101), row('B', 50)])]}).errors.join(), /符号が反転/);
});
test('同じ行の重複：値も同じなら1本、違えばその行だけ外して前回の値を残す。形の不備はその行だけ外す', () => {
  const w = log(); assert.deepEqual(names(tidyDay('x', day([row('A', 1), row('A', 1), row('B', 2)]), w)), ['A', 'B']);
  const d = mergeDay('x', tidyDay('x', day([row('A', 1), row('A', 9), row('B', 2)], T2), w), day([row('A', 5), row('B', 5)]), w);
  assert.deepEqual(d.actual.lines.map(l => [l.name, l.values[0]]), [['B', 2], ['A', 5]]); assert.match(w.out.join(), /違う値で重複.*A/);
  const raw = (n, kv, e) => ({sdlNm: {value: n}, daKv: {value: kv}, dir: {value: e}}), f = {voltage: 'daKv', direction: 'dir'};
  assert.equal(usableRows([raw('A', '500', '甲→乙'), raw('B', '500', '甲'), raw('C', '', '甲→乙'), raw('D', '1,000', '甲→'), {}], f, 'x', w).length, 1); assert.match(w.out.at(-1), /4行/);
  assert.throws(() => usableRows([raw('B', '500', '甲')], f, 'x', w), /no usable rows/);
  assert.equal(usableRows([raw('B', '500', '甲⇒乙')], {...f, bothEnds: false}, 'x', w).length, 1, '関西の運用容量の書き方');
});
test('連系線：推定の2線のように対象外にした行は残さない', () => {
  const w = log(), d = carryRows('tie-flow', day([row('A', 1)], T2), day([row('A', 1), row('推定', 2), row('C', 3)]), l => l.name !== '推定', w); assert.deepEqual(names(d), ['A', 'C']);
});
test('連系線の作り直し（tie-flow.mjs）：計算に使う行が欠ければ推定しない。空欄になった線・運用容量は前回の値を残し、両端の表が変わっても行は重ならない', async () => {
  const {mkdtempSync, mkdirSync, writeFileSync, rmSync} = await import('node:fs'), {tmpdir} = await import('node:os'), {join} = await import('node:path'), {execFileSync} = await import('node:child_process');
  const {TIE_HEADER, TIE_ROWS, tieTime} = await import('../scripts/tie-csv.mjs'), {validateFlowDays} = await import('../scripts/validate-flow.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'tie-flow-'));
  const csv = (code, mw, cap = 1000, rev = cap === '' ? '' : -cap) => writeFileSync(join(dir, `data/raw/occto-tie-${D}/${code}.csv`), [TIE_HEADER, ...Array.from({length: TIE_ROWS}, (_, i) => ['線', D.replaceAll('-', '/'), tieTime(i), cap, rev, 0, 0, 0, 0, 0, 0, 0, 0, mw, 0, 0].join(','))].join('\r\n'));
  const area = (f, edit = l => l) => writeFileSync(join(dir, `public/data/${f}.json`), JSON.stringify({days: [day(publishedRows()[f].actual.map(r => ({...r, note: '', values: Array(48).fill(10)})).map(edit).filter(Boolean))]}));
  const tie = join(dir, 'public/data/tie-flow.json'), run = () => { execFileSync(process.execPath, ['--experimental-strip-types', join(import.meta.dirname, '../scripts/tie-flow.mjs')], {cwd: dir, stdio: 'pipe'}); const d = JSON.parse(readFileSync(tie, 'utf8')).days; validateFlowDays(d); return d[0]; };
  const has = (d, n) => d.actual.lines.find(l => l.name === n);
  try {
    mkdirSync(join(dir, `data/raw/occto-tie-${D}`), {recursive: true}); mkdirSync(join(dir, 'public/data'), {recursive: true});
    csv('15', 500); csv('02', 300); area('chubu-flow'); area('kansai-flow');
    const full = run(); assert.ok(has(full, '三重東近江線') && has(full, '越前嶺南線'));
    for (const [f, n] of [['chubu-flow', '三岐幹線'], ['chubu-flow', '三重連絡線'], ['kansai-flow', '山城東線'], ['kansai-flow', '南近江線'], ['kansai-flow', '北近江線']]) for (const edit of [l => l.name.startsWith(n) ? null : l, l => l.name.startsWith(n) ? {...l, carriedFrom: T1} : l]) {
      rmSync(tie, {force: true}); area(f, edit); const d = run(); assert.ok(!has(d, '三重東近江線') && !has(d, '越前嶺南線'), n); assert.ok(has(d, '相馬双葉幹線'), 'ほかの連系線は続ける'); area(f);
    }
    // 前回分の両端が今の表と違い、値と容量が空欄になった
    full.actual.lines.find(l => l.name === '相馬双葉幹線').to = '南いわき開閉所'; writeFileSync(tie, JSON.stringify({days: [full]})); csv('02', '', '');
    const kept = run(); assert.equal(kept.actual.lines.filter(l => l.name === '相馬双葉幹線').length, 1); assert.equal(has(kept, '相馬双葉幹線').values[0], 300); assert.ok(has(kept, '相馬双葉幹線').carriedFrom !== undefined); assert.equal(kept.capacities.filter(c => c.name === '相馬双葉幹線').length, 2);
    // 0 の公表（両向き・片方の向き）と、潮流が今回の値の線には、前回の運用容量を当てない
    const caps = d => d.capacities.filter(c => c.name === '相馬双葉幹線').map(c => [c.id.at(-1), c.capacityMW]), again = (...a) => { writeFileSync(tie, JSON.stringify({days: [full]})); csv('02', ...a); return caps(run()); };
    assert.deepEqual(again(200, 0, 0), []); assert.deepEqual(again(200, 0, -900), [['r', 900]]); assert.deepEqual(again('', 0, 0), []); assert.deepEqual(again('', 0, ''), [['r', 1000]]); assert.deepEqual(again(200, '', ''), []);
    csv('02', 200); const back = run(); assert.equal(back.actual.lines.filter(l => l.name === '相馬双葉幹線').length, 1); assert.equal(has(back, '相馬双葉幹線').values[0], 200);
    // 両端の表が変わった前回分があっても、値があれば今回の1行だけ
    back.actual.lines.find(l => l.name === '相馬双葉幹線').to = '南いわき開閉所'; writeFileSync(tie, JSON.stringify({days: [back]})); assert.equal(run().actual.lines.filter(l => l.name === '相馬双葉幹線').length, 1);
  } finally { rmSync(dir, {recursive: true, force: true}); }
});
test('検証③：30日の窓から外れた日にしかない行は数えない。残っている日付の行が減れば今までどおり失敗', () => {
  const many = ['A', 'B', 'C', 'D'].map(n => row(n, 100)), few = many.slice(0, 2), d = (l, k) => day(l, T1, `2026-12-0${k}`);
  assert.deepEqual(compareFlow('x', {days: [d(few, 3), d(few, 2), d(many, 1)]}, {days: [d(few, 4), d(few, 3), d(few, 2)]}).errors, []);
  assert.match(compareFlow('x', {days: [d(many, 3), d(many, 2)]}, {days: [d(few, 3), d(few, 2)]}).errors.join(), /割合/);
});
test('公表の行の一覧：10データがそろい、値はなく、対応表の全行を含む。最新日との違いを警告の文にする', async () => {
  const rows = publishedRows(), file = JSON.parse(readFileSync('config/occto-rows.json', 'utf8'));
  assert.deepEqual(Object.keys(rows), SPLIT_FLOWS);
  for (const [k, v] of Object.entries(file.flows)) for (const [t, list] of Object.entries(v)) { assert.ok(list.every(r => r.length === 5), k + t); assert.equal(new Set(list.map(r => r[0])).size, list.length, k + t); }
  for (const [k, v] of Object.entries(rows)) assert.equal(new Set(v.actual.map(rowKey)).size, v.actual.length, k + ' の実績に同じ行はない');
  assert.deepEqual(Object.values(rows).map(v => v.actual.length), [34, 40, 88, 81, 11, 54, 29, 25, 71, 11]);
  const ky = rows['kyushu-flow'].actual.map(r => ({...r, values: Array(48).fill(1)})), at = lines => ({date: D, actual: {lines}, capacities: []});
  assert.equal(rowsChange('kyushu-flow', at(ky)), null);
  const gone = ky.filter(r => r.name !== '新鹿児島線'); assert.match(rowsChange('kyushu-flow', at(gone)), /一覧にあって今ない 1行（新鹿児島線）/);
  assert.match(rowsChange('kyushu-flow', at(ky.map(r => r.name === '新鹿児島線' ? {...r, carriedFrom: T1} : r))), /今ない 1行/, '残した行も、今の表にはない');
  assert.match(rowsChange('kyushu-flow', at([...gone, {...ky[0], name: '別の名前'}])), /今ない 1行.*一覧にない 1行（別の名前/);
});
test('テストに使う日：欠けた行は30日のほかの日から、どこにもなければ値なしで足し、一覧にない行は除く', () => {
  const list = publishedRows()['hokuriku-flow'], full = (date, drop = []) => ({date, actual: {times: times(date), lines: list.actual.filter((_, i) => !drop.includes(i)).map(r => ({...r, note: '', values: Array(48).fill(7)}))}, capacities: list.capacities.map(r => ({...r, capacityMW: 5}))});
  const days = [full('2026-12-30', [0, 1]), full('2026-12-29', [0, 1]), full('2026-12-28', [0])]; days[0].actual.lines.push(row('新しい行', 1));
  const t = typicalDay({days}), by = new Map(t.actual.lines.map(l => [l.id, l]));
  assert.equal(t.date, '2026-12-30'); assert.equal(t.actual.lines.length, list.actual.length); assert.ok(!by.has('x-新しい行'));
  assert.equal(by.get(list.actual[1].id).values[0], 7); assert.ok(by.get(list.actual[0].id).values.every(v => v === null));
});
// OCCTO の応答の形から作って確かめる
const H = Object.fromEntries(Array.from({length: 48}, (_, i) => [`colonLbl${i + 1}`, {label: `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`}]));
const response = (list, v) => ({root: {errMessage: null, bizRoot: {header: H, table: {table1: {table1: {totalPage: '1', rows: list.map(r => ({sdlNm: {value: r.name}, daKv: {value: String(r.voltageKV)}, flowHukuSeiHuku: {value: `${r.from}→${r.to}`}, ...Object.fromEntries(Object.keys(H).map(k => [k, {value: String(v)}]))}))}}}}}});
const NO_CAP = {root: {errMessage: [{msgId: 'YA000010SW'}]}};
test('新鹿児島線：行が戻った日から、照合・経路・検証がそのまま通り、潮流が当たる（1日だけ・半々・全部。書き方の揺れと起点・終点の入れ替わりも同じ）', async () => {
  const {reviewedKyushuDay} = await import('../src/kyushu-domain.ts'), {referenceFlowPath} = await import('../src/flow-path.ts');
  const line = JSON.parse(readFileSync('public/data/kyushu-trunk.json', 'utf8')).lines.find(l => l.id === 'kyushu-220-新鹿児島線');
  const all = publishedRows()['kyushu-flow'].actual, gone = all.filter(r => r.name !== '新鹿児島線'), sk = all.find(r => r.name === '新鹿児島線'); assert.equal(gone.length, 70);
  const date = k => new Date(Date.UTC(2026, 11, 30 - k)).toISOString().slice(0, 10), w = log();
  const make = (list, k, v) => settleDay('kyushu-flow', kyushuSnapshot(response(list, v), NO_CAP, date(k), T1), undefined, w);
  const before = {days: Array.from({length: 30}, (_, k) => make(gone, k + 1, 100))};
  for (const [n, back] of [[1, sk], [15, sk], [30, sk], [1, {...sk, name: '新　鹿児島線', from: ' ' + sk.from}], [1, {...sk, from: sk.to, to: sk.from}]]) {
    const after = {days: Array.from({length: 30}, (_, k) => make(k < n ? [...gone, back] : gone, k, 100))};
    assert.deepEqual(compareFlow('kyushu-flow', before, after).errors, [], n + '日'); checkRegression(before, after.days);
    after.days.forEach((d, k) => { const hit = reviewedKyushuDay(d).actual.lines.filter(r => referenceFlowPath(r, [line], false)); assert.equal(hit.length, k < n ? 1 : 0); if (k < n) assert.equal(hit[0].values[0], 100); });
    assert.equal(after.days[0].actual.lines.at(-1).id, sk.id, 'ID は変わらない'); assert.equal(rowsChange('kyushu-flow', after.days[0]), null);
  }
});
test('東北の線の ID：運用容量の行がなくても一覧の番号のまま。一覧にない行は、ほかの行の番号を使わない', () => {
  const known = publishedRows()['occto-tohoku'].actual, src = [{retrievedAt: T1}, {retrievedAt: T1}], geo = {facilities: []};
  assert.ok(known.every(r => /^\d{4}$/.test(r.id)));
  assert.deepEqual(tohokuSnapshot(response(known, 1), NO_CAP, D, src, geo).actual.lines.map(l => l.id), known.map(r => r.id));
  const cap = (no, name) => ({sdlNo: {value: no}, sdlNm: {value: name}, daKv1: {value: '500'}, flowHukuSeiHuku1: {value: '丙→丁'}, unyr: {value: '100'}, ktiYuin: {value: ''}});
  const caps = {root: {errMessage: null, bizRoot: {table: {table1: {table1: {totalPage: '1', rows: [cap('1', '新線甲'), cap('99', '新線乙')]}}}}}};
  const ids = tohokuSnapshot(response(['新線甲', '新線乙'].map(name => ({name, voltageKV: 500, from: '丙', to: '丁'})), 1), caps, D, src, geo).actual.lines.map(l => l.id);
  assert.match(ids[0], /^th-[0-9a-f]{16}$/); assert.equal(ids[1], '0099');
});
test('佐久間東幹線：片方の行だけのとき、残った行を別の区間に当てない。ほかの線の当て方は変わらない', async () => {
  const {rowPassesLine} = await import('../src/flow-path.ts'), {candidateGeometry} = await import('../src/real-domain.ts'), {reviewedTokyoDay} = await import('../src/tokyo-domain.ts');
  const lines = JSON.parse(readFileSync('public/data/tokyo-trunk.json', 'utf8')).lines, rows = reviewedTokyoDay(typicalDay(JSON.parse(readFileSync('public/data/tokyo-flow.json', 'utf8')))).actual.lines;
  const no = rows.flatMap(r => candidateGeometry(r, lines).filter(g => !rowPassesLine(r, lines, g)).map(g => g.id)).sort(); assert.deepEqual(no, ['tokyo-section-83', 'tokyo-section-99']);
  const tie = JSON.parse(readFileSync('public/data/tie-flow.json', 'utf8')), dc = JSON.parse(readFileSync('public/data/tohoku-dc-osm.json', 'utf8')).lines; for (const l of dc) if (tie.lineAliases[l.id]) l.flowNames = tie.lineAliases[l.id];
  const north = typicalDay(tie).actual.lines.find(l => l.name === '北本直流幹線'); assert.ok(candidateGeometry(north, dc).length > 1); assert.ok(candidateGeometry(north, dc).every(g => rowPassesLine(north, dc, g)), '北本直流幹線の全区間');
  const src = readFileSync('src/real.ts', 'utf8'); assert.ok(src.includes('m.length===1&&!rowPassesLine(') && src.includes('function lineActual(g:GeoLine){const matches=lineMatches(g);'));
});
test('詳細パネルの注意：残した前回の公表値の取得時刻を出す。残していなければ出さない', async () => {
  const {flowCardNotes} = await import('../src/detail-panel.ts'), f = {mw: 5, from: '甲', to: '乙', time: 't', usage: null, usageColor: '#999', capacityMW: null, spark: [], sparkIndex: 0};
  assert.ok(!flowCardNotes(f).some(n => /その後の取得/.test(n)));
  assert.ok(flowCardNotes({...f, carried: {at: '2026-12-30T01:30:00.000Z', row: true}}).includes('潮流は 12/30 10:30 JST 取得の値（その後の取得では OCCTO の表に使える行がない）。'));
  assert.ok(flowCardNotes({...f, carried: {at: '2026-12-30T01:30:00.000Z', row: false}}).some(n => /この時刻の値が空欄/.test(n)));
});
