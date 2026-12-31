// 2026-11-09 保留93（オーナー回答「(a) で承認」）：潮流データの「表の形」（実績の行の ID の組と、運用容量の行の ID の組）。
// OCCTO の表は日によって形が変わることがある（例：北海道 10/29・11/9 は運用容量に北幌延線の行がない）。
// テストは「いつもの形の最新の日」で行い（typicalDay）、最新日の形の変化は検証の警告で知らせて配置は止めない（shapeChange、scripts/validate-flows.mjs）。docs/RULES.md 5節。
// 行はどの線でも消えたり戻ったりするので（2026-12-31 オーナー指示、保留177-D）、typicalDay は公表の行の一覧（config/occto-rows.json）にあってその日にない行を足し、一覧にない行を除いて返す。
// これで照合表・線・経路の点検は、OCCTO の表の増減に関係なく全部の行で続く。
// ID は10データとも、日をまたいでも同じ行（線名・両端・電圧）を指す（2026-11-09 確認）ので ID で比べる。

import {publishedRows} from './occto-rows.mjs';

const observed = days => (days ?? []).filter(d => d.actual?.lines?.some(l => l.values.some(Number.isFinite))).sort((a, b) => b.date.localeCompare(a.date));
const key = rows => JSON.stringify((rows ?? []).map(r => r.id).sort());
/** 日数の最も多い形。同じ日数なら新しい日の形（days は新しい順） */
const mode = keys => { const n = new Map(); for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1); let best = null; for (const k of keys) if (best === null || n.get(k) > n.get(best)) best = k; return best; };

/** 観測のある日の、実績・運用容量それぞれ最も多い形。運用容量が0行（未公表）の日は運用容量の数に入れない */
export function typicalShapes(days) {
  const obs = observed(days);
  return {actual: mode(obs.map(d => key(d.actual.lines))), capacity: mode(obs.filter(d => d.capacities?.length).map(d => key(d.capacities)))};
}

function pickTypical(days) {
  const s = typicalShapes(days), day = observed(days).find(d => key(d.actual.lines) === s.actual && (s.capacity === null || key(d.capacities) === s.capacity));
  if (!day) throw Error('実績と運用容量がいつもの形でそろう日がない');
  return day;
}
/** 行の ID から10データのどれかを決め、その行の一覧を返す（一覧の行が1つもなければ null） */
function listFor(days) {
  const ids = new Set((days ?? []).flatMap(d => d.actual?.lines?.map(l => l.id) ?? []));
  let best = null, n = 0;
  for (const list of Object.values(publishedRows())) { const k = list.actual.filter(r => ids.has(r.id)).length; if (k > n) { best = list; n = k; } }
  return best;
}
/**
 * テストに使う日：実績・運用容量の両方がいつもの形の、最新の日。運用容量の行がある日が1日もないデータは実績だけで選ぶ。
 * 10データのどれかなら、一覧にない行を除いてから選び（いつもの形がそろう日がなければ、運用容量のある最新の日）、一覧にあってその日にない行を足す：
 * 行も値も30日の中のいちばん新しいほかの日のもの、30日のどこにもなければ値なし（null。0 では埋めない）。テストだけで使い、画面・配信データには使わない
 */
export function typicalDay(flow) {
  const list = listFor(flow.days); if (!list) return pickTypical(flow.days);
  const ids = {actual: new Set(list.actual.map(r => r.id)), capacities: new Set(list.capacities.map(r => r.id))};
  const days = observed(flow.days).map(d => ({...d, actual: {...d.actual, lines: d.actual.lines.filter(l => ids.actual.has(l.id))}, capacities: (d.capacities ?? []).filter(c => ids.capacities.has(c.id))}));
  let day; try { day = pickTypical(days); } catch { day = days.find(d => d.capacities.length) ?? days[0]; }
  const fill = (rows, all, get, empty) => [...rows, ...all.filter(r => !rows.some(x => x.id === r.id)).map(r => days.map(d => get(d).find(x => x.id === r.id)).find(Boolean) ?? {...r, ...empty})];
  return {...day, actual: {...day.actual, lines: fill(day.actual.lines, list.actual, d => d.actual.lines, {note: '', values: Array(48).fill(null)})}, capacities: fill(day.capacities, list.capacities, d => d.capacities, {capacityMW: null})};
}

/** 線名を Actions のログに出す形にする（制御文字を除き、% CR LF を符号にする。:: は命令の区切りにならないよう全角にする） */
export const logSafe = s => plainSafe(String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A').replace(/[\u0000-\u001f\u007f]/g, ''));
/** 例外の文に外部の文字（線名・エラー文）を入れるときの形：制御文字を空白にし、命令の目印（:: と旧形式の ##[）を全角にする。何度かけても同じ（2026-12-31 保留177-B） */
export const plainSafe = s => String(s).replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ').replace(/::/g, '：：').replace(/##\[/g, '＃＃［');

/** 観測のある最新の日の形を、いつもの形と比べる。戻り値：{date, actual:{added,removed}, capacity:{added,removed}|'未公表'} 変わらなければ null */
export function shapeChange(days) {
  const latest = observed(days)[0]; if (!latest) return null;
  const s = typicalShapes(days), diff = (rows, typical) => {
    const now = new Set((rows ?? []).map(r => r.id)), base = new Set(JSON.parse(typical ?? '[]')), names = new Map((rows ?? []).map(r => [r.id, r.name]));
    for (const d of observed(days)) for (const r of [...d.actual.lines, ...(d.capacities ?? [])]) if (!names.has(r.id)) names.set(r.id, r.name);
    const pick = ids => ({count: ids.length, names: ids.slice(0, 3).map(id => logSafe(names.get(id) ?? id))});
    return {added: pick([...now].filter(id => !base.has(id))), removed: pick([...base].filter(id => !now.has(id)))};
  };
  const actual = diff(latest.actual.lines, s.actual);
  const capacity = s.capacity === null ? null : latest.capacities?.length ? diff(latest.capacities, s.capacity) : '未公表';
  const changed = x => x && x !== '未公表' && (x.added.count || x.removed.count);
  return changed(actual) || changed(capacity) || capacity === '未公表' ? {date: latest.date, actual, capacity} : null;
}

/** ログの1行（::warning:: の後ろ） */
export function shapeMessage(name, c) {
  c = {...c, date: logSafe(c.date)};
  const part = (label, x) => `${label} +${x.added.count}行${x.added.names.length ? '（' + x.added.names.join('、') + '）' : ''}・−${x.removed.count}行${x.removed.names.length ? '（' + x.removed.names.join('、') + '）' : ''}`;
  if (c.capacity === '未公表' && !(c.actual.added.count || c.actual.removed.count)) return `運用容量が未公表：${name} ${c.date}`;
  return `表の形の変化：${name} ${c.date} ${part('実績', c.actual)}${c.capacity === '未公表' ? '・運用容量は未公表' : c.capacity ? '・' + part('運用容量', c.capacity) : ''}`;
}
