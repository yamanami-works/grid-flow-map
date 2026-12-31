// OCCTO の表の行は、どの線でも消えたり戻ったりする（2026-12-31 オーナー指示、保留177-D）。1行の増減がほかの線の更新・表示に影響しないようにする処理。
// - 公表の行の一覧 config/occto-rows.json：10データの実績・運用容量の行の ID・線名・電圧・両端だけ（値は入れない）。
//   使い道は、行の ID を変えないこと・消えた行と新しい行の警告（validate-flows.mjs）・テストで欠けた行を補うこと（flow-shape.mjs の typicalDay）。画面では使わない
//   一覧を作り直す：node scripts/occto-rows.mjs --write（今の一覧に、public/data の30日分にある新しい行を足す。行は減らさない。足した行は対応表の見直しが要る）
// - mergeDay：同じ日付の取り直しで欠けた行・コマだけ、前回の公表値を残す（docs/RULES.md 5節）
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {logSafe} from './flow-shape.mjs';

const FILE = new URL('../config/occto-rows.json', import.meta.url);
const norm = s => String(s ?? '').normalize('NFKC').replace(/\s/g, '');
/** 同じ行か：線名・両端の全角半角と空白の違い、起点と終点の入れ替わりは同じ行とみなす。別の名前は推測でつながない */
export const rowKey = r => [norm(r.name), r.voltageKV, ...[norm(r.from), norm(r.to)].sort()].join('|');
const reversedOf = (a, b) => norm(a.from) !== norm(b.from) && norm(a.from) === norm(b.to);

let cache = null;
/** 10データの行の一覧。{<データ名>: {actual:[{id,name,voltageKV,from,to}], capacities:[…]}} */
export function publishedRows() {
  if (cache) return cache;
  const open = rows => rows.map(([id, name, voltageKV, from, to]) => ({id, name, voltageKV, from, to: to ?? undefined}));
  const {flows} = JSON.parse(readFileSync(FILE, 'utf8'));
  return cache = Object.fromEntries(Object.entries(flows).map(([k, v]) => [k, {actual: open(v.actual), capacities: open(v.capacities)}]));
}

export const warnRows = m => console.log((process.env.GITHUB_ACTIONS === 'true' ? '::warning::' : '注意：') + logSafe(m));
const some = names => names.slice(0, 3).join('、') + (names.length > 3 ? 'ほか' : '');

/** 応答の行のうち、線名・電圧・「起点→終点」がそろったものだけを使う（形の不備はその行だけ外して警告）。全部外れたら例外。
 *  bothEnds:false は「→」のない欄も通す（関西の運用容量は「北摂変電所⇒西播変電所」の形で、表示のときに分ける） */
export function usableRows(rows, {voltage, direction, bothEnds = true}, label, warn = warnRows) {
  const text = v => typeof v === 'string' && v.trim() !== '';
  const bad = [], ok = rows.filter(r => {
    const kv = String(r?.[voltage]?.value ?? '').replace(/,/g, '').trim(), ends = r?.[direction]?.value;
    const good = text(r?.sdlNm?.value) && kv !== '' && Number.isFinite(Number(kv)) && text(ends) && ends.split('→').every(text) && (ends.split('→').length === 2 || !bothEnds && !ends.includes('→'));
    if (!good) bad.push(String(r?.sdlNm?.value ?? '名前なし')); return good;
  });
  if (rows.length && !ok.length) throw Error('Incomplete OCCTO response: no usable rows');
  if (bad.length) warn(`行の形の不備（その行だけ使わない）：${label} ${bad.length}行（${some(bad)}）`);
  return ok;
}

// 線名・両端の書き方の揺れを一覧にそろえ、ID を変えない（起点・終点の向きは公表のまま）。一覧にない行はそのまま
function canonical(row, byKey, keepId = false) {
  const k = byKey.get(rowKey(row)); if (!k) return row;
  const rev = reversedOf(row, k), out = {...row, id: keepId ? row.id : k.id, name: k.name, from: rev ? k.to : k.from, to: rev ? k.from : k.to};
  return ['id', 'name', 'from', 'to'].every(f => out[f] === row[f]) ? row : out;
}
const uniqueByKey = rows => { const m = new Map(); for (const r of rows) m.set(rowKey(r), m.has(rowKey(r)) ? null : r); return new Map([...m].filter(e => e[1])); };
const minus = v => v === null || v === 0 ? v : -v;
const cells = rows => rows.reduce((n, l) => n + l.values.filter((v, i) => Number.isFinite(v) && !l.carriedCells?.[i]).length, 0);

/** 書き方をそろえ、同じ行の重複を片付ける（値も同じなら1本に、値が違えばどちらが正しいか決められないので両方外す） */
export function tidyDay(name, day, warn = warnRows) {
  const known = publishedRows()[name] ?? {actual: [], capacities: []}, actual = uniqueByKey(known.actual), caps = uniqueByKey(known.capacities);
  const groups = new Map();
  for (const l of day.actual.lines) { const row = canonical(l, actual), k = rowKey(row); groups.set(k, [...(groups.get(k) ?? []), row]); }
  const lines = [], same = [], differ = [];
  for (const g of groups.values()) {
    const equal = g.every(l => l.values.every((v, i) => v === (reversedOf(l, g[0]) ? minus(g[0].values[i]) : g[0].values[i])));
    if (equal) lines.push(g[0]); else differ.push(g[0].name);
    if (equal && g.length > 1) same.push(g[0].name);
  }
  if (same.length) warn(`同じ行の重複（1本にした）：${name} ${day.date} ${some(same)}`);
  if (differ.length) warn(`同じ行が違う値で重複（その行だけ使わない）：${name} ${day.date} ${some(differ)}`);
  return {...day, actual: {...day.actual, lines}, capacities: day.capacities.map(c => canonical(c, caps, true))};
}

/**
 * 同じ日付の前回分（prev）と合わせる。前回あって今回ない行・コマだけ前回の公表値を残し（0・仮の値では埋めない）、ほかは今回の値にする。
 * 残した行は carriedFrom、残したコマは carriedCells（コマの番号→時刻）に、その値を取得した最初の時刻を持つ。行・コマが戻れば今回の値になり、印は消える。
 * 前回の行（残した分を除く）のうち今回もある行の数か、その行の値のあるコマの数が半分未満なら、壊れた応答とみて例外（その地域は前回分のまま）。
 * 今回の行の総数でなく前回と同じ行で数えるので、線名や両端が一斉に変わった応答も例外になる。
 */
export function mergeDay(name, day, prev, warn = warnRows) {
  if (!prev?.actual?.lines?.length) return day;
  const fresh = prev.actual.lines.filter(l => !l.carriedFrom), keys = new Set(fresh.map(rowKey)), now = day.actual.lines.filter(l => keys.has(rowKey(l)));
  if (now.length * 2 < fresh.length || cells(now) * 2 < cells(fresh)) throw Error(`前回の同じ日の半分未満しかない応答（前回と同じ行で数えた）：${day.date} 行${fresh.length}→${now.length}・値のあるコマ${cells(fresh)}→${cells(now)}`);
  return carryRows(name, day, prev, () => true, warn);
}
/** mergeDay の「残す」部分だけ。carriable(行) が偽の行は残さない（連系線の推定値など）。keyOf は同じ行の見分け方（連系線は両端を本アプリの表で決めていて変わりうるので ID） */
export function carryRows(name, day, prev, carriable = () => true, warn = warnRows, keyOf = rowKey) {
  const old = new Map(prev.actual.lines.filter(carriable).map(l => [keyOf(l), l])), cellNames = [];
  const at = l => l.carriedFrom ?? prev.retrievedAt;
  const lines = day.actual.lines.map(l => {
    const p = old.get(keyOf(l)); if (!p) return l;
    old.delete(keyOf(l));
    const rev = keyOf === rowKey && reversedOf(l, p), carriedCells = {};
    const values = l.values.map((v, i) => { const w = p.values[i]; if (Number.isFinite(v) || !Number.isFinite(w)) return v; carriedCells[i] = p.carriedCells?.[i] ?? at(p); return rev ? minus(w) : w; });
    if (!Object.keys(carriedCells).length) return l;
    cellNames.push(l.name); return {...l, values, carriedCells};
  });
  const rows = [...old.values()].filter(l => l.values.some(Number.isFinite)).map(l => ({...l, carriedFrom: at(l)}));
  if (rows.length) warn(`今回の表にない行（前回の値を残した）：${name} ${day.date} ${rows.length}行（${some(rows.map(l => l.name))}）`);
  if (cellNames.length) warn(`空欄になった時刻（前回の値を残した）：${name} ${day.date} ${cellNames.length}行（${some(cellNames)}）`);
  return rows.length || cellNames.length ? {...day, actual: {...day.actual, lines: [...lines, ...rows]}} : day;
}

/** 観測のある最新の日を一覧と比べた警告の文（なければ null）。別の名前になった行は、消えた行と新しい行の両方に出る。残した行（carriedFrom）は消えた行に数える */
export function rowsChange(name, day) {
  const known = publishedRows()[name]; if (!known || !day) return null;
  const diff = (rows, list) => {
    const now = new Set(rows.map(rowKey)), base = new Set(list.map(rowKey)), names = xs => [...new Set(xs.map(r => r.name))];
    return {gone: names(list.filter(r => !now.has(rowKey(r)))), added: names(rows.filter(r => !base.has(rowKey(r))))};
  };
  const part = (label, d) => [d.gone.length ? `${label}の一覧にあって今ない ${d.gone.length}行（${some(d.gone)}）` : '', d.added.length ? `${label}の一覧にない ${d.added.length}行（${some(d.added)}。対応表の見直しが要る）` : ''];
  const parts = [...part('実績', diff(day.actual.lines.filter(l => !l.carriedFrom), known.actual)), ...(day.capacities?.length ? part('運用容量', diff(day.capacities, known.capacities)) : [])].filter(Boolean);
  return parts.length ? `公表の行：${name} ${day.date} ${parts.join('・')}` : null;
}

if (process.argv[1]?.endsWith('occto-rows.mjs')) {
  if (process.argv[2] !== '--write') { console.error('使い方：node scripts/occto-rows.mjs --write'); process.exit(2); }
  const {SPLIT_FLOWS} = await import('./flow-split.mjs'), old = existsSync(FILE) ? publishedRows() : {}, flows = {};
  for (const name of SPLIT_FLOWS) {
    const {days} = JSON.parse(readFileSync(`public/data/${name}.json`, 'utf8')), pick = (list, get) => {
      const m = new Map((list ?? []).map(r => [r.id, r]));
      for (const d of [...days].sort((a, b) => b.date.localeCompare(a.date))) for (const r of get(d)) if (!m.has(r.id)) m.set(r.id, r);
      return [...m.values()].map(r => [r.id, r.name, r.voltageKV, r.from, r.to]).sort((a, b) => a[0] < b[0] ? -1 : 1);
    };
    flows[name] = {actual: pick(old[name]?.actual, d => d.actual.lines), capacities: pick(old[name]?.capacities, d => d.capacities)};
    console.log(name, '実績', flows[name].actual.length, '運用容量', flows[name].capacities.length);
  }
  const text = Object.entries(flows).map(([k, v]) => ` ${JSON.stringify(k)}:{\n` + Object.entries(v).map(([t, rows]) => `  "${t}":[\n${rows.map(r => '   ' + JSON.stringify(r)).join(',\n')}\n  ]`).join(',\n') + '\n }').join(',\n');
  writeFileSync(FILE, `{"note":"OCCTO が公表した行の一覧（ID・線名・電圧kV・起点・終点。値は入れない）。出典：OCCTO 系統情報サービス。作り方と使い道は scripts/occto-rows.mjs",\n"flows":{\n${text}\n}}\n`);
}
