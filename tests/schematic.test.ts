// 模式図の配置表と、既存の地理データ・行の向き・計算値の照合（2026-12-30、保留172。docs/RULES.md 4節「模式図」）。
// 日々変わる潮流には頼らず、固定の見本（tests/fixtures/schematic-rows-20261201.json）を使う
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {LINES, NODES, AREAS, TIES, NANPUKU, isTap} from '../src/schematic-layout.ts';
import {rowDirection, nanpukuFlow, areaNet, tieDirection} from '../src/schematic-flow.ts';
import {uniqueAssets} from '../src/regions.ts';
import {withoutTokyoOverlap} from '../src/tokyo-domain.ts';

type Line = {id: string; assetId?: string; name: string; voltageKV: number; currentType?: string; status?: string; paths: [number, number][][]; connections?: {status: string; facilities: {id: string; name: string}[]}[]};
type Facility = {id: string; assetId?: string; name: string; kind: string; status?: string};
const read = (f: string) => JSON.parse(readFileSync(`public/data/${f}`, 'utf8'));
const files = new Map<string, string>(read('catalog.json').datasets.map((d: {id: string; url: string}) => [d.id, d.url.replace('./data/', '')]));
const geo = (id: string) => read(files.get(id)!) as {lines: Line[]; facilities: Facility[]};
// 画面の全国の地図データ（src/real.ts の load・nationalView）と同じ合わせ方
const dc = geo('tohoku-dc'), base = geo('tohoku-trunk'), hokkaido = geo('hokkaido-trunk'), tokyo = geo('tokyo-trunk'), chubu = geo('chubu-trunk');
base.lines.push(...dc.lines.filter(l => !base.lines.some(x => x.id === l.id))); base.facilities.push(...dc.facilities.filter(f => !base.facilities.some(x => x.id === f.id)));
const west = ['hokuriku', 'kansai', 'chugoku', 'shikoku', 'kyushu'].map(r => geo(r + '-trunk'));
const FC_KEEP = new Set(['tokyo-fc-shinshinano-60hz', 'tokyo-fc-hida-shinano-dc']);
const lines = uniqueAssets([...withoutTokyoOverlap(base.lines as never, tokyo.lines as never), ...hokkaido.lines, ...withoutTokyoOverlap(tokyo.lines as never, chubu.lines as never, FC_KEEP), ...chubu.lines, ...west.flatMap(g => g.lines)] as Line[]);
const facilities = uniqueAssets([base, hokkaido, tokyo, chubu, ...west].flatMap(g => g.facilities));
const lineById = new Map(lines.map(l => [l.id, l])), facilityById = new Map(facilities.map(f => [f.id, f]));
const ends = (ids: string[]) => new Set(ids.flatMap(id => (lineById.get(id)!.connections ?? []).flatMap(c => c.facilities.map(f => f.id))));
const nameOf = (l: (typeof LINES)[number]) => lineById.get(l.ids[0])?.name ?? l.ids[0];
const fixture = JSON.parse(readFileSync('tests/fixtures/schematic-rows-20261201.json', 'utf8')) as {rows: [string, string, number, string, string, 1 | -1][]; nanpuku: Record<'hokuriku' | 'chubu', {name: string; from: string; to: string; values: number[]}[]>};

test('図の線231本（ID 233個）・設備174か所。全部が全国の地理データにあり、線の ID は重ならない', () => {
  const ids = LINES.flatMap(l => l.ids), nodes = Object.values(NODES).flatMap(n => n.ids);
  assert.equal(LINES.length, 231); assert.equal(ids.length, 233); assert.equal(new Set(ids).size, 233); assert.equal(Object.keys(NODES).length, 174);
  assert.deepEqual(ids.filter(id => !lineById.has(id)), []); assert.deepEqual(nodes.filter(id => !facilityById.has(id)), []);
  assert.equal(new Set(nodes).size, nodes.length);
});
test('図の線の両端が、地理データの接続先の設備と一致する', () => {
  const bad: string[] = [];
  for (const l of LINES) { const got = ends(l.ids); for (const e of [l.a, l.b]) if (!isTap(e) && !NODES[e].ids.some(id => got.has(id))) bad.push(nameOf(l) + '：' + e); }
  // 地理データの北本直流幹線は区間が分かれていて、上北変換所側の端は接続先の設備が付いていない（最寄りは上北変換所、約200m）
  assert.deepEqual(bad, ['北本直流幹線：上北変']);
});
test('図の分岐点が、地理データで相手の線とつながる点と一致する', () => {
  const bad: string[] = [], points = (id: string) => new Set(lineById.get(id)!.paths.flat().map(p => p.join()));
  for (const l of LINES) for (const e of [l.a, l.b]) if (isTap(e)) {
    const other = LINES.find(x => x.ids.includes(e.tap)); assert.ok(other, `${nameOf(l)} の分岐の相手 ${e.tap} が図にない`);
    const on = other.ids.map(points), mine = l.ids.flatMap(id => lineById.get(id)!.paths.flatMap(p => [p[0], p[p.length - 1]])).map(p => p.join());
    if (!mine.some(p => on.some(s => s.has(p)))) bad.push(nameOf(l));
  }
  assert.deepEqual(bad, []);
});
test('全国の500kV・北海道275kVで図にない線は、理由付きの一覧にあるものだけ', () => {
  const REASON: Record<string, string> = {
    '玄海幹線2号線南線': '玄海幹線２Ｌ南線・玄海幹線1号線と重なる区間（図では1本にまとめた）',
    '0009線': '名前が伏せられた線で、パンフレットの画面にも見当たらない',
    '大間幹線': '建設中（パンフレットの画面にない）',
  };
  const shown = new Set(LINES.flatMap(l => l.ids)), north = new Set(hokkaido.lines.map(l => l.id));
  const rest = lines.filter(l => !shown.has(l.id) && l.currentType !== 'dc' && (l.voltageKV >= 500 || (l.voltageKV === 275 && north.has(l.id)))).map(l => l.name);
  assert.deepEqual([...new Set(rest)].sort(), Object.keys(REASON).sort());
});
test('連系線の枠・エリアの差引が使う線は図にあり、どの連系線も両側のエリアで符号が逆', () => {
  const ids = new Set(LINES.flatMap(l => l.ids));
  for (const t of TIES) assert.ok(t.line === NANPUKU || ids.has(t.line), t.line);
  assert.equal(TIES.length, 10); assert.equal(AREAS.length, 9);
  for (const t of TIES) {
    const sides = AREAS.flatMap(a => a.ties.filter(([id]) => id === t.line).map(([, s]) => [a.name, s] as const));
    assert.deepEqual(sides.map(s => s[0]).sort(), [t.left, t.right].sort(), t.line);
    // 起点側のエリアは送電（-1）、もう一方は受電（1）
    for (const [name, s] of sides) assert.equal(s, name === t.from ? -1 : 1, t.line + ' ' + name);
  }
  // 起点側のエリアは、線の a の設備が収録されている地域と合う
  assert.equal(facilityById.get(NODES['新山口'].ids[0])?.name, '新山口変電所');
});
test('連系線の枠の矢印：流れの先のエリアへ向く。0（流れなし）と欠測（未確認）は分けて、矢印にしない', () => {
  const l = {left: '九州', from: '九州'}, r = {left: '九州', from: '中国'};
  assert.deepEqual([5, -5, 0, -0, null].map(v => tieDirection(l, v)), ['right', 'left', 'none', 'none', null]);
  assert.deepEqual([5, -5, 0, -0, null].map(v => tieDirection(r, v)), ['left', 'right', 'none', 'none', null]);
  for (const t of TIES) { // 正の値は起点側から相手側へ。送電側・受電側（エリアの差引の符号）とも合う
    const to = (v: number) => tieDirection(t, v) === 'right' ? t.right : t.left, sign = (name: string) => AREAS.find(a => a.name === name)!.ties.find(([id]) => id === t.line)![1];
    assert.equal(to(1), t.from === t.left ? t.right : t.left, t.line); assert.equal(to(-1), t.from, t.line);
    assert.equal(sign(to(1)), 1, t.line + '：矢印の先は受電'); assert.equal(-sign(to(-1)), 1, t.line);
  }
  const src = readFileSync('src/schematic.ts', 'utf8');
  assert.match(src, /e\.dir\.textContent = flows \? '' : way === 'none' \? '流れなし' : '未確認'/); assert.match(src, /set\(e\.arrow, \{ display: flows \? null : 'none'.*'aria-label': label \}\)/, '矢印と文字は片方だけを出す');
});
test('公表の行の向き：166行すべてで、図の線の向きが決まり、確かめた向きと同じ', () => {
  const names = (e: (typeof LINES)[number]['a']) => isTap(e) ? [] : NODES[e].ids.map(id => facilityById.get(id)!.name);
  assert.equal(fixture.rows.length, 166);
  for (const [id, name, voltageKV, from, to, dir] of fixture.rows) { const l = LINES.find(x => x.ids[0] === id); assert.ok(l, id); assert.equal(rowDirection({name, voltageKV, from, to}, names(l.a), names(l.b)), dir, `${name} ${from}→${to}`); }
});
test('行の両端が図の両端と結び付かないときは、向きを決めない', () => {
  assert.equal(rowDirection({name: 'x', voltageKV: 500, from: '甲変電所', to: '乙変電所'}, ['丙変電所'], ['丁変電所']), null);
  assert.equal(rowDirection({name: 'x', voltageKV: 500, from: '甲', to: '乙'}, ['甲変電所'], []), 1, '片側が分岐点なら、名前のある側だけで決める');
});
test('南福光の計算値：北陸側と中部側の平均。片側の欠測・行なしは未確認（null）', () => {
  const {hokuriku, chubu} = fixture.nanpuku;
  assert.equal(nanpukuFlow(hokuriku, chubu, 1), 923);
  const gap = (ls: typeof hokuriku) => ls.map((l, i) => i ? l : {...l, values: [null, null] as (number | null)[]});
  assert.equal(nanpukuFlow(gap(hokuriku), chubu, 1), null); assert.equal(nanpukuFlow(hokuriku, gap(chubu), 1), null); assert.equal(nanpukuFlow(hokuriku, [], 1), null);
  assert.equal(nanpukuFlow(hokuriku.slice(1), chubu, 1), null, '2行のうち1行がない日は、残りだけで計算しない');
  assert.equal(nanpukuFlow([...hokuriku, {...hokuriku[0], name: '新しい線'}], chubu, 1), null, '行が増えたときも計算しない');
  assert.equal(nanpukuFlow(hokuriku.map(l => ({...l, values: [0]})), chubu.map(l => ({...l, values: [0]})), 0), 0, '公表値の0は0のまま');
});
test('エリアの差引：足し引き。1本でも欠測なら未確認（null）、0 は 0', () => {
  const v: Record<string, number | null> = {a: 100, b: -30, c: null, z: 0};
  assert.equal(areaNet([['a', 1], ['b', -1]], k => v[k]), 130); assert.equal(areaNet([['a', 1], ['c', 1]], k => v[k]), null); assert.equal(areaNet([['z', 1]], k => v[k]), 0);
});
test('模式図は値を自分で計算しない：使用率・運用容量・行は地図と同じ関数から受け取り、必要なときだけ読み込む', () => {
  const real = readFileSync('src/real.ts', 'utf8'), view = readFileSync('src/schematic.ts', 'utf8');
  assert.match(real, /row:lineActual\(g\)\?\?null/); assert.match(real, /occtoUsageInfo\(row,mw\)/); assert.match(real, /await import\('\.\/schematic'\)/);
  assert.doesNotMatch(real, /^import \{[^}]*\} from '\.\/schematic';/m, '型だけを読み込む（起動時に画面のコードを入れない）');
  assert.doesNotMatch(view, /capacityUsageInfo|fetch\(/);
  // 画面に入れる HTML は固定の文だけ。データの値は textContent・属性で入れる
  assert.equal((view.match(/innerHTML/g) ?? []).length, 1); assert.doesNotMatch(view.slice(view.indexOf('const HTML'), view.indexOf('export class')), /\$\{/);
});
