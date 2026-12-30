// 潮流の粒子の色決めと描き方（2026-12-30）。地図（src/flow-canvas.ts）と模式図（src/schematic.ts）で同じものを使う。
// 以前は色決めが real.ts、描画が flow-canvas.ts にあった。地図の見た目は変えていない
import { colors } from './domain.ts';
export type Band = keyof typeof colors;
// blink：運用容量の100%超（2026-10-10）。色に加えて太さと点滅でも区別する（動きを減らす設定では点滅しない）
// still：潮流0MW（OCCTOの原本が「0」）。流れがないので粒子を動かさない（2026-10-10）
export type ParticleLook = { color: string; weight: number; edge?: { color: string; weight: number }; blink?: boolean; still?: boolean };
/** 背景ごとの色。unknownEdge・overEdge は粒子の外側の縁（暗い背景では付けない） */
export type ParticlePalette = Record<Band, string> & { unknownEdge?: string; overEdge?: string };
// 地図：容量不明の塗りは凡例と同じ明るい灰。止まった粒子も同じ塗り（2026-11-07：0MWかつ容量不明だけ濃い灰 colors.unknown になっていたのを統一）
// 容量不明（灰色）の粒子は濃い縁を付ける。灰色のままだと薄い色の線や500kVの青の上で見えなくなる（越美幹線・飛騨分岐線など、2026-10-02）
// 100%超（紫）は太く・点滅させ、濃い紫の縁を付ける（色だけに頼らない。2026-10-10）
export const MAP_PALETTE: ParticlePalette = { ...colors, low: '#fff', unknown: '#d3d9de', unknownEdge: '#2f3a44', overEdge: '#3d1259' };
/** 潮流0MW（still）は使用率の色のまま止める。100%超は太く点滅 */
export function particleLook(band: Band, still: boolean, weight: number, palette: ParticlePalette): ParticleLook {
  const over = band === 'over' && !still;
  const edge = over ? palette.overEdge && { color: palette.overEdge, weight: weight + 5 } : band === 'unknown' ? palette.unknownEdge && { color: palette.unknownEdge, weight: weight + 2.5 } : undefined;
  return { color: palette[band], weight: over ? weight + 2 : weight, ...(over ? { blink: true } : {}), ...(still ? { still } : {}), ...(edge ? { edge } : {}) };
}
export const DASH: [number, number] = [2, 19];
const SPEED = 42 / 1.2; // px/秒（CSS の stroke-dashoffset:-42 を 1.2秒）
// 描き直しは毎秒20回まで（2026-10-10 表示速度の改善。動く速さは時刻から計算するので見た目の速さは同じ）
export const FRAME_MS = 50;
export type DrawItem = { pts: { x: number; y: number }[]; p: ParticleLook };
/** 粒子を1回描く。elapsed＝動き始めてからのミリ秒、slow＝動きを減らす設定 */
export function drawParticles(ctx: CanvasRenderingContext2D, items: DrawItem[], elapsed: number, slow: boolean, dash: [number, number] = DASH) {
  const offset = -(elapsed / 1000 * SPEED / (slow ? 3.3 : 1)) % (dash[0] + dash[1]);
  ctx.setLineDash(dash); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  const stroke = (pts: DrawItem['pts'], color: string, width: number) => { ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y); ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(); };
  const pulse = slow ? 1 : 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(elapsed / 1000 * Math.PI * 2 / 0.8));
  for (const { p, pts } of items) if (p.edge) { ctx.globalAlpha = p.blink ? pulse : 1; ctx.lineDashOffset = p.still ? 0 : offset; stroke(pts, p.edge.color, p.edge.weight); }
  for (const { p, pts } of items) { ctx.globalAlpha = p.blink ? pulse : 1; ctx.lineDashOffset = p.still ? 0 : offset; stroke(pts, p.color, p.weight); }
  ctx.globalAlpha = 1;
}
