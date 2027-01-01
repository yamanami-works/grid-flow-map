// 模式図の計算（2026-12-30）：公表の行の向きを図の線の向きに合わせる、南福光の計算値、エリアの差引。画面を持たない（tests/schematic.test.ts）
import { endpointName } from './endpoint-aliases.ts';
import { normalizeName } from './real-domain.ts';
type Row = { name: string; voltageKV: number; from: string; to: string };
const short = (s: string) => normalizeName(s).replace(/(変電所|開閉所|変換所|発電所|連系所)$/, '');
/** 図の線の両端（a・b）の設備名と行の起点・終点を比べる。1＝行の正方向が a→b、-1＝b→a、null＝決められない（値を出さない）。分岐点の側は名前が空 */
export function rowDirection(row: Row, a: string[], b: string[]): 1 | -1 | null {
  const from = endpointName(row, row.from), to = endpointName(row, row.to);
  const score = (x: string, names: string[]) => { const k = short(x); return Math.max(0, ...names.map(n => normalizeName(n) === normalizeName(x) ? 3 : short(n) === k ? 2 : k.length > 1 && normalizeName(n).includes(k) ? 1 : 0)); };
  const fwd = score(from, a) + score(to, b), rev = score(from, b) + score(to, a);
  return fwd === rev ? null : fwd > rev ? 1 : -1;
}
type FlowLine = { name: string; from: string; to: string; values: (number | null)[] };
const HUB = /^南福光/;
// 南福光につながる公表の行。日によって行が欠けたり増えたりしたら、残りの行だけでは収支にならないので計算しない
const HUB_ROWS = { hokuriku: ['加賀福光線', '能越幹線'], chubu: ['越美幹線'] };
/** 南福光（北陸→中部が正）：つながる地内送電線の収支の、北陸側と中部側の平均。行の過不足・1本でも欠測なら null */
export function nanpukuFlow(hokuriku: FlowLine[], chubu: FlowLine[], index: number): number | null {
  const into = (lines: FlowLine[], names: string[]) => { // 南福光へ入る向きの合計
    const hub = lines.filter(l => HUB.test(l.from) !== HUB.test(l.to)); if (hub.map(l => normalizeName(l.name)).sort().join() !== names.map(normalizeName).sort().join()) return null;
    let sum = 0; for (const l of hub) { const v = l.values[index]; if (v == null || !Number.isFinite(v)) return null; sum += HUB.test(l.to) ? v : -v; }
    return sum;
  };
  const h = into(hokuriku, HUB_ROWS.hokuriku), c = into(chubu, HUB_ROWS.chubu);
  return h === null || c === null ? null : Math.round((h - c) / 2);
}
/** 連系線の枠の向き。mw は from→相手が正、left・right は図の左右。null＝欠測（未確認）、'none'＝流れなし（公表値が0）。欠測と0は分ける */
export const tieDirection = (t: { left: string; from: string }, mw: number | null): 'right' | 'left' | 'none' | null => mw === null ? null : mw === 0 ? 'none' : (mw > 0) === (t.from === t.left) ? 'right' : 'left';
/** エリアの連系線の差引（正＝受電）。1本でも欠測なら null */
export function areaNet(ties: readonly (readonly [string, 1 | -1])[], value: (id: string) => number | null): number | null {
  let sum = 0; for (const [id, sign] of ties) { const v = value(id); if (v === null) return null; sum += v * sign; }
  return sum;
}
