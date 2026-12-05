// 作り直しの印（2026-12-05 オーナー承認 保留159、docs/RULES.md 5節「自動配置」）。
// 公開中のサイトから前回分を読み戻せない（カタログが 404・sha256 がまったくない）ときに、空から始めてよいことを示す。
// 印は config/rebuild-from-empty.json（中身 {"date":"YYYY-MM-DD"}）。オーナーの承認のうえでコミットし、push はオーナーが行う
// （ワークフローの入力では指定できない。外部から手動実行を起動する鍵が漏れても、空からのやり直しを起こせないように）。
// 有効なのは日付が日本時間の今日か前日のときだけ。古い・未来の日付は無視（消し忘れても2日で無効になる）。形・暦の誤りは例外（配置しない）。
// restore-flows.mjs が空から始めたときだけ DONE を書き、validate-flows.mjs はそれを見る（日付の判定を1回にして、日本時間の0時をまたいでも食い違わないように）。
import {readFileSync} from 'node:fs';
import path from 'node:path';

export const FLAG = 'config/rebuild-from-empty.json';
export const DONE = 'tmp/rebuild-from-empty.done';

const jstDays = now => { const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Tokyo'}).format(now); return [today, new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10)]; };

/** 印が有効か。ファイルなし→false、日付が日本時間の今日・前日→true、それ以外の日付→false。形・暦の誤りは例外 */
export function rebuildAllowed({root = '.', now = new Date()} = {}) {
  let text;
  try { text = readFileSync(path.join(root, FLAG), 'utf8'); } catch (e) { if (e.code === 'ENOENT') return false; throw e; }
  let json;
  try { json = JSON.parse(text); } catch { throw Error(FLAG + ' が JSON でない'); }
  const keys = json && typeof json === 'object' && !Array.isArray(json) ? Object.keys(json) : [];
  const date = json?.date;
  if (keys.length !== 1 || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Error(FLAG + ' の形が違う（{"date":"YYYY-MM-DD"} だけ）');
  const t = Date.parse(date + 'T00:00:00Z');
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) throw Error(FLAG + ' の日付が暦にない: ' + date);
  return jstDays(now).includes(date);
}
