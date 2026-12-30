// 9エリア（沖縄を除く）の需要の表示（2026-12-30）。データは public/data/demand.json（scripts/fetch-demand.mjs、docs/RULES.md 5節）
type Day = { date: string; retrievedAt: string; values: (number | null)[] };
export type Demand = { schemaVersion: 1; unit: string; days: Day[] };
export const isDemand = (d: unknown): d is Demand => {
  const x = d as Demand | null;
  return !!x && x.schemaVersion === 1 && x.unit === '万kW' && Array.isArray(x.days) && x.days.every(q => typeof q?.date === 'string' && typeof q.retrievedAt === 'string' && Array.isArray(q.values) && q.values.length === 48 && q.values.every(v => v === null || Number.isFinite(v)));
};
const dayOf = (d: Demand | null, date: string) => d?.days.find(x => x.date === date);
/** 表示中の時刻（30分ごとの番号）の値。その日・その時刻の値がなければ null（未確認） */
export const demandAt = (d: Demand | null, date: string, index: number): number | null => dayOf(d, date)?.values[index] ?? null;
/** 値のある最新の時刻から120分を超えたら、更新が止まっているとみなす（取得日時では見ない） */
export function demandStale(d: Demand | null, now: number): boolean {
  if (!d) return false; // 読み込み中。読めなければ値の欄が「未確認」になる
  for (const x of [...d.days].reverse()) for (let i = 47; i >= 0; i--) if (x.values[i] !== null) return now - (Date.parse(x.date + 'T00:00:00+09:00') + i * 1800000) > 120 * 60000;
  return true;
}
/** 押したときの説明 */
export function demandLines(d: Demand | null, date: string, index: number): string[] {
  const x = dayOf(d, date), got = x && new Date(Date.parse(x.retrievedAt) + 9 * 3600000), at = got && (Number.isNaN(got.getTime()) ? '未確認' : got.toISOString().slice(0, 16).replaceAll('-', '/').replace('T', ' '));
  return [
    '北海道・東北・東京・中部・北陸・関西・中国・四国・九州の9エリアの需要の合計です（沖縄を除く）。',
    'OCCTOの「電力使用状況（でんき予報）」の10エリア計から、沖縄を引いて計算しています。',
    `表示している値は ${date.replaceAll('-', '/')} ${String(index >> 1).padStart(2, '0')}:${index % 2 ? '30' : '00'} の5分間隔の実績です。連系線の潮流（30分の平均）とは時刻の区切りが違います。`,
    ...(demandAt(d, date, index) === null ? ['この時刻の値は、まだ公表されていないか、取得できていません。'] : []),
    ...(at ? [`取得日時：${at}`] : []),
    '出典：OCCTO系統情報サービス（本アプリで加工）',
  ];
}
