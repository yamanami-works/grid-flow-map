// Reference descriptions, not a verified OSM topology or operating-capacity join.
export const dcReferences = [
  { name: '北本直流幹線', from: '函館変換所', to: '上北変換所', voltage: 'DC ±250 kV', source: 'J-POWER 統合報告書2025', url: 'https://www.jpower.co.jp/ir/pdf/rep2025/jpower_integrated2025_all_print.pdf' },
  { name: '北斗今別直流幹線（新北本連系）', from: '北斗変換所', to: '今別変換所', voltage: 'DC 250 kV', source: 'ほくでんネットワーク 新北海道本州間連系設備の概要（2019年）', url: 'https://www.hepco.co.jp/info/2018/__icsFiles/afieldfile/2019/03/28/190328.pdf' },
];
// 北海道・本州間の連系線（2026-10-10）：OCCTOの運用容量・潮流は「北海道・本州間電力連系設備」（北本・新北本の2設備合計）の値。
// 線ごとの設備容量は各社の公表値。新北本は増強工事で60万kW（合計120万kW）になる計画（完成時期は一次資料で未確認）。
const HOKUHON_GROUP = '北海道・本州間電力連系設備（北本・新北本の2設備合計）の運用容量（OCCTO、30分値）。この線だけの値ではありません';
const HOKUHON = { group: HOKUHON_GROUP, equipmentMW: 600, equipmentNote: '北本連系設備（電源開発）', source: { name: '電源開発 北海道・本州間電力連系設備 新設ケーブルの使用開始について', date: '2012-12-10', url: 'https://www.jpower.co.jp/news/2012/12/oshirase121210.html' } };
export const tieCapacityNotes: Record<string, { group: string; equipmentMW: number; equipmentNote: string; plan?: string; source: { name: string; date: string; url: string } }> = {
  '北本直流幹線': HOKUHON,
  '北斗今別直流幹線（新北本連系）': { group: HOKUHON_GROUP, equipmentMW: 300, equipmentNote: '新北本連系設備（ほくでんネットワーク）、現在', plan: '増強工事で600 MW（2設備合計1,200 MW）になる計画。完成時期は一次資料で未確認', source: { name: 'ほくでんネットワーク 新北本連系設備', date: '', url: 'https://www.hepco.co.jp/network/stable_supply/efforts/north_reinforcement/index.html' } },
};
// 運用容量が複数の線の合計で、線ごとの設備容量の公表値を持たない連系線の行（キーは scripts/tie-flow.mjs の行コード）。
// 行07：OCCTOの「西播東岡山線・山崎智頭線」は2線合計の1行で、潮流・運用容量とも同じ合計値を2線に当てている。行03：周波数変換設備は4変換所の合計を飛騨信濃直流幹線にだけ当てている（2026-12-08）
export const tieCapacityGroups: Record<string, string> = {
  '03': '周波数変換設備（新信濃・飛騨信濃・佐久間・東清水の4変換所合計）の運用容量（OCCTO、30分値）。この線だけの値ではありません',
  '07': 'OCCTO連系線「西播東岡山線・山崎智頭線」（2線合計）の運用容量（OCCTO、30分値）。この線だけの値ではありません',
};
// 潮流の欄に出す合計の1行（キーは行コード。値が0・欠測の日も出す。2026-12-08）。行01 の名称は運用容量の欄（HOKUHON_GROUP）に合わせて「北本・新北本」
export const tieFlowGroups: Record<string, string> = {
  '01': '潮流・運用容量とも北本・新北本の2設備の合計値。この線だけの値ではありません',
  '03': '潮流・運用容量とも4変換所（新信濃・飛騨信濃・佐久間・東清水）の合計値。この線だけの値ではありません',
  '07': '潮流・運用容量とも西播東岡山線・山崎智頭線の2線の合計値。この線だけの値ではありません',
};
/** 連系線の行 ID（tie-<行コード>-…）が tieFlowGroups にあれば、潮流の欄の1行を返す */
export function tieFlowGroupNote(id: string): string | null {
  const code = /^tie-(\d+)-/.exec(id)?.[1];
  return code ? tieFlowGroups[code] ?? null : null;
}
/** 表示に使った運用容量が tieCapacityGroups の行のもの（id が tie-cap-<行コード>- で始まり、値がある）なら注記を返す。地内の容量・値なしは null */
export function tieCapacityGroupNote(caps: { id: string; capacityMW: number | null }[]): string | null {
  for (const c of caps) { const code = /^tie-cap-(\d+)-/.exec(c.id)?.[1]; if (code && c.capacityMW !== null && tieCapacityGroups[code]) return tieCapacityGroups[code]; }
  return null;
}
