// 9エリア（沖縄を除く）の需要の表示（2026-12-30。エリア別とグラフは 2027-01-01）。データは public/data/demand.json（scripts/fetch-demand.mjs、docs/RULES.md 5節）
type Values = (number | null)[];
type Day = { date: string; retrievedAt: string; values: Values; areas?: unknown };
/** 並べる順。name は模式図のエリアの名前と同じ */
export const DEMAND_KEYS = [['total', '9エリア合計'], ['hokkaido', '北海道'], ['tohoku', '東北'], ['tokyo', '東京'], ['chubu', '中部'], ['hokuriku', '北陸'], ['kansai', '関西'], ['chugoku', '中国'], ['shikoku', '四国'], ['kyushu', '九州']] as const;
export type DemandKey = typeof DEMAND_KEYS[number][0];
/** 表示中の日の需要。value は表示中の時刻の値、values は30分ごとの48個（null は未確認） */
export type DemandItem = { key: DemandKey; name: string; value: number | null; values: Values; lines: string[] };
export type DemandView = { date: string; index: number; items: DemandItem[] };
export type Demand = { schemaVersion: 1; unit: string; days: Day[] };
export const isDemand = (d: unknown): d is Demand => {
  const x = d as Demand | null;
  return !!x && x.schemaVersion === 1 && x.unit === '万kW' && Array.isArray(x.days) && x.days.every(q => typeof q?.date === 'string' && typeof q.retrievedAt === 'string' && Array.isArray(q.values) && q.values.length === 48 && q.values.every(v => v === null || Number.isFinite(v)));
};
const dayOf = (d: Demand | null, date: string) => d?.days.find(x => x.date === date);
const NONE: Values = Array(48).fill(null);
/** ありえる範囲（万kW。scripts/demand.mjs の保存時の範囲と同じ）。外れた値は未確認にする（桁外れの値でグラフの目盛りが終わらなくなるのも防ぐ） */
const RANGE = { total: [3000, 20000], area: [1, 9999] } as const;
const inRange = (v: number | null, [min, max]: readonly [number, number]) => v !== null && v >= min && v <= max ? v : null;
/** その日の合計かエリア別の値と取得日時。エリア別がない日・形が違うときは null（9エリア計の表示は続ける） */
function part(x: Day | undefined, key: DemandKey): { retrievedAt: string; values: Values } | null {
  if (!x) return null;
  if (key === 'total') return { retrievedAt: x.retrievedAt, values: x.values.map(v => inRange(v, RANGE.total)) };
  const a = x.areas && typeof x.areas === 'object' && Object.hasOwn(x.areas, key) ? (x.areas as Record<string, { retrievedAt?: unknown; values?: unknown } | null>)[key] : null;
  return a && typeof a.retrievedAt === 'string' && Array.isArray(a.values) && a.values.length === 48 && a.values.every(v => v === null || Number.isFinite(v)) ? { retrievedAt: a.retrievedAt, values: (a.values as Values).map(v => inRange(v, RANGE.area)) } : null;
}
/** 表示中の時刻（30分ごとの番号）の値。その日・その時刻の値がなければ null（未確認） */
export const demandAt = (d: Demand | null, date: string, index: number): number | null => inRange(dayOf(d, date)?.values[index] ?? null, RANGE.total);
/** 値のある最新の時刻から120分を超えたら、更新が止まっているとみなす（取得日時では見ない） */
export function demandStale(d: Demand | null, now: number): boolean {
  if (!d) return false; // 読み込み中。読めなければ値の欄が「未確認」になる
  for (const x of [...d.days].reverse()) for (let i = 47; i >= 0; i--) if (inRange(x.values[i], RANGE.total) !== null) return now - (Date.parse(x.date + 'T00:00:00+09:00') + i * 1800000) > 120 * 60000;
  return true;
}
/** 押したときの説明 */
export function demandLines(d: Demand | null, date: string, index: number, key: DemandKey = 'total'): string[] {
  const x = part(dayOf(d, date), key), got = x && new Date(Date.parse(x.retrievedAt) + 9 * 3600000), at = got && (Number.isNaN(got.getTime()) ? '未確認' : got.toISOString().slice(0, 16).replaceAll('-', '/').replace('T', ' '));
  return [
    ...(key === 'total' ? ['北海道・東北・東京・中部・北陸・関西・中国・四国・九州の9エリアの需要の合計です（沖縄を除く）。', 'OCCTOの「電力使用状況（でんき予報）」の10エリア計から、沖縄を引いて計算しています。'] : [`${DEMAND_KEYS.find(([k]) => k === key)![1]}エリアの需要です。OCCTOの「電力使用状況（でんき予報）」の値です。`]),
    `表示している値は ${date.replaceAll('-', '/')} ${String(index >> 1).padStart(2, '0')}:${index % 2 ? '30' : '00'} の5分間隔の実績です。連系線の潮流（30分の平均）とは時刻の区切りが違います。`,
    'グラフは毎時0分・30分の値を結んだものです。縦軸は0から始まりません。値のない時刻は線を切っています。',
    ...((x?.values[index] ?? null) === null ? ['この時刻の値は、まだ公表されていないか、取得できていません。'] : []),
    ...(at ? [`取得日時：${at}`] : []),
    '出典：OCCTO系統情報サービス（本アプリで加工）',
  ];
}
/** 画面に渡す形（合計と9エリア） */
export const demandView = (d: Demand | null, date: string, index: number): DemandView => ({ date, index, items: DEMAND_KEYS.map(([key, name]) => { const values = part(dayOf(d, date), key)?.values ?? NONE; return { key, name, value: values[index] ?? null, values, lines: demandLines(d, date, index, key) }; }) });
/** グラフの縦軸：きりのよい目盛り（3〜5本くらい） */
export function niceScale(min: number, max: number): { lo: number; hi: number; step: number } {
  const raw = Math.max((max - min) / 3, 1), power = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].map(k => k * power).find(k => k >= raw)!, lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  return { lo, hi: hi > lo ? hi : lo + step, step };
}
/** グラフの線。値のない時刻で切る。前後に値のない1点は点になる（線の端を丸くして描く） */
export function chartPath(values: Values, x: (i: number) => number, y: (v: number) => number): string {
  return values.map((v, i) => v === null ? '' : `${i && values[i - 1] !== null ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}${(!i || values[i - 1] === null) && (values[i + 1] ?? null) === null ? 'h0' : ''}`).join('');
}
