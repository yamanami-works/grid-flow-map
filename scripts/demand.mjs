// 9エリア（沖縄を除く）の需要：OCCTO の「でんき予報」の5分間隔の実績を読み、30分ごとの値にする（2026-12-30 保留172 オーナー承認、docs/RULES.md 5節）。
// 9エリアの値＝エリア計（10エリア）−沖縄。エリア別の値（areas）は任意の項目で、9エリアの和が合計と合うものだけを入れる（2027-01-01 保留178）。0・空欄は「まだ値がない」として null（欠測）。0 で埋めない。ここは読み取りと検証だけで、通信はしない（取得は fetch-demand.mjs）
import {inflateRawSync} from 'node:zlib';

export const DEMAND_NAME = 'OCCTO 系統情報サービス（需給関連情報 需要実績・5分間隔値）', DEMAND_URL = 'https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/LOGIN_login';
/** 残す日数。画面で選べる30日＋日付が変わった直後（新しい日の値がまだない間）の1日 */
export const KEEP_DAYS = 31;
/** エリア別の需要：配信データの項目名と、OCCTO の画面のエリアの番号 */
export const DEMAND_AREAS = [['hokkaido', '01'], ['tohoku', '02'], ['tokyo', '03'], ['chubu', '04'], ['hokuriku', '05'], ['kansai', '06'], ['chugoku', '07'], ['shikoku', '08'], ['kyushu', '09']];
const MIN = 3000, MAX = 20000, AREA_MAX = 9999; // 9エリア計・1エリアとしてありえる範囲（万kW）
const EXPECTED_TIMES = Array.from({length: 288}, (_, i) => String(Math.floor(i / 12)).padStart(2, '0') + ':' + String(i % 12 * 5).padStart(2, '0'));

/** ZIP の中の1つのファイルを取り出す（ZIP でなければそのまま）。1つでない・大きすぎる・形が違うものは失敗 */
export function unzipSingle(bytes, maxBytes = 1024 * 1024) {
  const b = Buffer.from(bytes);
  if (b.length < 4 || b.readUInt32LE(0) !== 0x04034b50) { if (b.length > maxBytes) throw Error('大きすぎる'); return b; }
  const end = b.lastIndexOf(Buffer.from('504b0506', 'hex'));
  if (end < 0 || end + 22 > b.length || b.readUInt16LE(end + 10) !== 1) throw Error('ZIP の中のファイルが1つでない');
  const dir = b.readUInt32LE(end + 16);
  if (dir + 46 > b.length || b.readUInt32LE(dir) !== 0x02014b50) throw Error('ZIP の形が違う');
  const method = b.readUInt16LE(dir + 10), size = b.readUInt32LE(dir + 20), full = b.readUInt32LE(dir + 24), local = b.readUInt32LE(dir + 42);
  if (full > maxBytes) throw Error('ZIP の中のファイルが大きすぎる');
  if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) throw Error('ZIP の形が違う');
  const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28), part = b.subarray(start, start + size);
  if (part.length !== size) throw Error('ZIP が途中で切れている');
  const out = method === 0 ? part : method === 8 ? inflateRawSync(part, {maxOutputLength: maxBytes}) : null;
  if (!out || out.length !== full) throw Error('ZIP を展開できない');
  return out;
}

/** でんき予報の CSV（Shift_JIS）から、その日の5分間隔の実績288個（万kW。値なしは null）。日付はエリアによって 2027/01/01 と 2027/1/1 がある */
export function parseDemandCsv(bytes, date) {
  const lines = new TextDecoder('shift_jis', {fatal: true}).decode(bytes).trim().split(/\r?\n/);
  const heads = lines.flatMap((l, i) => l.normalize('NFKC').startsWith('DATE,TIME,当日実績(5分間隔値)(万kW)') ? [i] : []);
  if (heads.length !== 1) throw Error('5分間隔値の見出しが違う');
  const rows = lines.slice(heads[0] + 1).map(l => l.split(','));
  if (rows.length !== 288) throw Error('5分間隔値が288行でない：' + rows.length);
  return rows.map((r, i) => {
    if (r[0]?.replace(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/, (_, y, m, d) => `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`) !== date || r[1]?.padStart(5, '0') !== EXPECTED_TIMES[i]) throw Error(`日付・時刻が違う：${i + 1}行目`);
    const v = (r[2] ?? '').trim(); if (v === '' || v === '-') return null;
    if (!/^\d{1,6}$/.test(v)) throw Error(`数値でない：${i + 1}行目`);
    return Number(v) || null;
  });
}

/** 9エリアの30分ごとの値48個（毎時0分・30分の5分間隔値。どちらかが欠測なら null） */
export function nineAreas(all, okinawa) {
  return Array.from({length: 48}, (_, i) => {
    const a = all[i * 6], o = okinawa[i * 6]; if (a == null || o == null) return null;
    const v = a - o; if (v < MIN || v > MAX) throw Error('9エリアの需要がありえない値：' + v + '万kW');
    return v;
  });
}
export const count = values => values.filter(v => v !== null).length;
/** 1エリアの30分ごとの値48個 */
export const areaValues = five => Array.from({length: 48}, (_, i) => five[i * 6] ?? null);

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/, HASH = /^[0-9a-f]{64}$/, text = (s, re) => typeof s === 'string' && re.test(s);
const areaOk = a => text(a?.retrievedAt, STAMP) && text(a.sha256, HASH) && Array.isArray(a.values) && a.values.length === 48 && a.values.every(v => v === null || Number.isInteger(v) && v >= 1 && v <= AREA_MAX) && count(a.values) > 0;
/** エリア別の値を確かめ、使えるものだけにした日を返す。形の違うエリアはそのエリアだけ、9エリアの和が合計と合わない日は全エリアを外す（例外にしない。9エリア計の表示と配置を止めないため） */
export function tidyAreas(day, warn = () => {}) {
  const {areas, ...rest} = day; if (areas === undefined) return rest;
  const own = k => areas !== null && typeof areas === 'object' && Object.hasOwn(areas, k) ? areas[k] : undefined, got = [], bad = [];
  for (const [k] of DEMAND_AREAS) { const a = own(k); if (a === undefined) continue; if (areaOk(a)) got.push([k, {retrievedAt: a.retrievedAt, sha256: a.sha256, values: a.values}]); else bad.push(k); }
  if (bad.length) warn(`需要：${day.date} のエリア別の形が違うので外す（${bad.join('、')}）`);
  if (got.length === DEMAND_AREAS.length) {
    const off = day.values.findIndex((v, i) => v !== null && got.every(([, a]) => a.values[i] !== null) && got.reduce((s, [, a]) => s + a.values[i], 0) !== v);
    if (off >= 0) { warn(`需要：${day.date} のエリア別の和が9エリア計と合わないので外す（${off >> 1}時${off % 2 ? '30' : '0'}分）`); return rest; }
  }
  return got.length ? {...rest, areas: Object.fromEntries(got)} : rest;
}

export function validateDemand(d) {
  if (d?.schemaVersion !== 1 || d.unit !== '万kW' || d.source?.name !== DEMAND_NAME || d.source?.url !== DEMAND_URL || !Array.isArray(d.days) || !d.days.length || d.days.length > KEEP_DAYS) throw Error('demand の形が違う');
  d.days.forEach((x, i) => {
    if (![x?.date, x?.retrievedAt, x?.sha256?.all, x?.sha256?.okinawa].every(s => typeof s === 'string')) throw Error('demand の項目が文字列でない');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date) || Number.isNaN(Date.parse(x.date)) || i && x.date <= d.days[i - 1].date) throw Error('demand の日付が違う：' + x.date);
    if (!STAMP.test(x.retrievedAt) || ![x.sha256.all, x.sha256.okinawa].every(h => HASH.test(h))) throw Error('demand の取得の記録が違う：' + x.date);
    if (!Array.isArray(x.values) || x.values.length !== 48 || !x.values.every(v => v === null || Number.isInteger(v) && v >= MIN && v <= MAX)) throw Error('demand の値が違う：' + x.date);
  });
  return d;
}
/** 値の数が多い方、同じ数なら新しく取った方（取り直しで値が減っても、前にあった値を消さない） */
const better = (x, o) => { const a = count(x.values), b = o ? count(o.values) : -1; return a > b || a === b && x.retrievedAt > o.retrievedAt ? x : o; };
/** 日ごとに合わせる。9エリア計とエリア別は、それぞれで better を選ぶ。新しい KEEP_DAYS 日だけ残す */
export function mergeDays(...lists) {
  const m = new Map();
  for (const raw of lists.flat()) {
    const x = tidyAreas(raw), o = m.get(x.date), {areas: _, ...main} = better(x, o), areas = {...o?.areas};
    for (const [k, a] of Object.entries(x.areas ?? {})) areas[k] = better(a, areas[k]);
    m.set(x.date, Object.keys(areas).length ? {...main, areas} : main);
  }
  return [...m.values()].sort((a, b) => a.date < b.date ? -1 : 1).slice(-KEEP_DAYS);
}
// 決めた項目だけを書く（読み戻した前回分に余分な項目があっても残さない）。エリア別は確かめたものだけ
export const document = days => { validateDemand({schemaVersion: 1, source: {name: DEMAND_NAME, url: DEMAND_URL}, unit: '万kW', days}); return {schemaVersion: 1, source: {name: DEMAND_NAME, url: DEMAND_URL}, unit: '万kW', days: days.map(x => tidyAreas(x)).map(({date, retrievedAt, sha256: {all, okinawa}, values, areas}) => ({date, retrievedAt, sha256: {all, okinawa}, values, ...(areas ? {areas} : {})}))}; };
export const stringify = d => { const {days, ...head} = d; return JSON.stringify(head).slice(0, -1) + ',"days":[\n' + days.map(x => JSON.stringify(x)).join(',\n') + '\n]}\n'; };
