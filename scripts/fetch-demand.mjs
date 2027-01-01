// 9エリア（沖縄を除く）の需要の合計とエリア別を取得して public/data/demand.json に書く（2026-12-30 保留172、2027-01-01 保留178 オーナー承認、docs/RULES.md 5節）。
//   node scripts/fetch-demand.mjs [<公開中のサイトの URL（https://…/）>] [--restore-only] [--fill <日数>]
// 1) サイトの URL があれば、公開中のサイトの前回分を読み戻し（data/catalog.json の sha256 と照合）、日ごとに合わせる。
// 2) --restore-only（main への push の配置）なら取得しない。
// 3) 今日と、前日か欠けている（合計・エリア別の値が48個そろっていない）過去日のどちらか1日を取得する（targetDays）。先に全部の日の合計（エリア計と沖縄の2つ）、その後にエリア別（9つ）。--fill は手元で最初の30日分をそろえるとき用で、その日数の範囲の欠けを全部取る。
// 4) 取得は全体で120秒を超えたら打ち切る（--fill のときは1日あたり120秒）。再試行なし。取れた日だけ合わせて書き、失敗しても前回分を残して終了コード0（潮流の配置を止めない）。
import {readFile, writeFile, rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {session, parseBody} from './fetch-occto.mjs';
import {checkBase} from './restore-flows.mjs';
import {get, warn as warnLine} from './fetch-nra-status.mjs';
import {unzipSingle, parseDemandCsv, nineAreas, areaValues, validateDemand, mergeDays, tidyAreas, document, stringify, count, DEMAND_AREAS} from './demand.mjs';

const FILE = 'public/data/demand.json', SD = 'https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/', LIMIT_MS = 120000, SHOWN_DAYS = 30;
const sha256 = b => createHash('sha256').update(b).digest('hex');
const jstIso = d => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 19) + '+09:00';
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

/** 応答は正しいが、まだ値が1つも公表されていない。通信の失敗ではないので、ログインはやり直さない */
class NotYet extends Error {}
/** OCCTO の画面と同じ順に要求する。エリア計は検索（headerInput）で日付を確定してから、エリア別（沖縄を含む）はそのまま、CSV の作成→ダウンロード */
export function demandFetcher(request) {
  let ready = null;
  const open = async () => { await request(SD + 'LOGIN_login'); for (const c of ['CC01S010C', 'CC01S011C']) await request(`${SD}${c}?fwExtention.pathInfo=${c}&fwExtention.prgbrh=0`, {'fwExtention.pathInfo': 'MENU'}); };
  const root = async (screen, form, sub) => {
    const r = parseBody(await request(SD + screen, {...form, 'fwExtention.actionSubType': sub}, true)).root;
    if ([r?.errMessage ?? []].flat().length) throw Error('OCCTO：' + JSON.stringify(r.errMessage).slice(0, 120));
    if (!r?.bizRoot?.header) throw Error('OCCTO の応答の形が違う');
    return r.bizRoot.header;
  };
  const csv = async (screen, form, ok) => { const h = await root(screen, form, ok); return request(SD + screen, {...form, 'fwExtention.actionSubType': 'download', downloadKey: h.downloadKey.value, requestToken: h.requestToken.value}); };
  const form = (screen, date) => { const d = date.replaceAll('-', '/'); return {'fwExtention.pathInfo': screen + 'C', 'fwExtention.prgbrh': '0', 'fwExtention.formId': screen + 'P', transitionContextKey: 'DEFAULT', 'fwExtention.actionType': 'reference', spcDay: d, spcDayHdn: d}; };
  const area = (date, code) => csv('CC01S011C', {...form('CC01S011', date), searchReqHdn: '[検索条件]指定日:' + date.replaceAll('-', '/'), areaCdAreaSumNon: code, tgtAreaHdn: code}, 'OKBtn');
  return {
  /** 9エリア計（エリア計−沖縄） */
  async total(date) {
    await (ready ??= open());
    const all = {...form('CC01S010', date), searchReqHdn: ''}, h = await root('CC01S010C', all, 'headerInput'); all.spcDayHdn = h.spcDayHdn.value; all.searchReqHdn = h.searchReqHdn.value;
    const a = await csv('CC01S010C', all, 'OKBtn1'), o = await area(date, '10');
    const values = nineAreas(parseDemandCsv(unzipSingle(a), date), parseDemandCsv(unzipSingle(o), date));
    if (!count(values)) throw new NotYet('まだ値がない');
    return {date, retrievedAt: jstIso(new Date()), sha256: {all: sha256(a), okinawa: sha256(o)}, values};
  },
  /** 1エリアの値（code は OCCTO のエリアの番号） */
  async area(date, code) {
    await (ready ??= open());
    const a = await area(date, code), values = areaValues(parseDemandCsv(unzipSingle(a), date));
    if (!count(values)) throw new NotYet('まだ値がない');
    return {retrievedAt: jstIso(new Date()), sha256: sha256(a), values};
  },
  };
}
/** 合計とエリア別の値が48個ずつそろっているか */
const full = x => !!x && count(x.values) === 48 && DEMAND_AREAS.every(([k]) => x.areas?.[k] && count(x.areas[k].values) === 48);
/** 取る日：今日と、前日か欠けている過去日（画面で選べる30日のうち、ないか full でない日）の1日。
 * 前日は、日付が変わった後に取って full になるまで。取っても欠測が残るときは、過去日と30分ごとに交互にする（前日だけで止まらないように）。過去日は30分ごとに順に替え、今日もう合計を取った日は、合計やエリア別に欠けが残っていても外す（公表のない日を1日に何度も取らない）。fill なら今日・前日と欠けた日の全部 */
export function targetDays(days, now, fill = 0) {
  const today = jstIso(now).slice(0, 10), yesterday = addDays(today, -1), y = days.find(x => x.date === yesterday);
  const after = t => t.slice(0, 10) >= today, tried = x => !!x && after(x.retrievedAt);
  const set = new Set(days.filter(x => full(x) || !fill && tried(x)).map(x => x.date)), missing = Array.from({length: (fill || SHOWN_DAYS) + 1}, (_, i) => addDays(today, -i)).filter(d => d !== today && d !== yesterday && !set.has(d)), slot = Math.floor(now.getTime() / 1800000);
  if (fill) return [today, yesterday, ...missing];
  const done = tried(y) && full(y) && DEMAND_AREAS.every(([k]) => after(y.areas[k].retrievedAt));
  if (!done && (!tried(y) || !missing.length || slot % 2 === 0)) return [today, yesterday];
  return [today, ...(missing.length ? [missing[(done ? slot : slot >> 1) % missing.length]] : [])];
}

export async function run({base = null, restoreOnly = false, fill = 0, now = new Date(), file = FILE, fetchImpl = fetch, limitMs = LIMIT_MS, wait, log = console.log} = {}) {
  const warn = m => warnLine(m, log);
  const read = d => validateDemand(d).days.map(x => tidyAreas(x, warn)); // エリア別の誤りでは止めず、その分だけ外して警告する
  let days = [], before = null;
  try { before = await readFile(file, 'utf8'); days = read(JSON.parse(before)); } catch (e) { if (e.code !== 'ENOENT') warn('手元の需要のファイルが読めない：' + e.message); }
  if (base) {
    try {
      checkBase(base);
      const t = Date.now(), cat = JSON.parse((await get(`${base}data/catalog.json?t=${t}`, {fetchImpl})).toString('utf8')), d = cat?.datasets?.find(x => x?.id === 'demand');
      if (!d) throw Error('サイトのカタログに demand がない（初回）');
      if (d.url !== './data/demand.json' || !/^[0-9a-f]{64}$/.test(d.sha256 ?? '')) throw Error('サイトのカタログの demand の形が違う');
      const bytes = await get(`${base}data/demand.json?t=${t}`, {fetchImpl});
      if (sha256(bytes) !== d.sha256) throw Error('sha256 が一致しない');
      days = mergeDays(days, read(JSON.parse(bytes.toString('utf8')))); log('需要：公開中のサイトの前回分を読み戻した');
    } catch (e) { warn('需要の前回分を読み戻せない：' + e.message); }
  }
  const got = [], areasGot = [];
  const save = async () => { if (!days.length) return; const text = stringify(document(days)); if (text !== before) { await writeFile(file + '.tmp', text); await rename(file + '.tmp', file); before = text; } };
  if (!restoreOnly) {
    let limit = null, client = null;
    const open = () => client ??= demandFetcher(session({retry: false, userAgent: 'grid-flow-map (demand)', ...(wait ? {wait} : {}), fetchImpl: (u, o) => fetchImpl(u, {...o, signal: AbortSignal.any([o.signal, limit])})}));
    const targets = targetDays(days, now, fill);
    for (const dates of fill ? targets.map(d => [d]) : [targets]) { // --fill は1日ずつ、時間の上限も1日ごと
      limit = AbortSignal.timeout(limitMs); const ok = [];
      const over = () => { if (limit.aborted) warn('需要：時間の上限で打ち切った（残りは次の回）'); return limit.aborted; };
      for (const date of dates) {
        if (over()) break;
        try { days = mergeDays(days, [await open().total(date)]); ok.push(date); got.push(date); }
        catch (e) { if (!(e instanceof NotYet)) client = null; warn(`需要：${date} を取得できない（前回分のまま）：${e.message}`); } // 失敗したらログインからやり直す
      }
      let failed = 0; // エリア別は、2つ続けて失敗したらこの回はやめる（OCCTO が止まっているときに要求を重ねない）
      areas: for (const date of ok) {
        const areas = {};
        try {
          for (const [key, code] of DEMAND_AREAS) {
            if (over()) break areas;
            try { areas[key] = await open().area(date, code); failed = 0; }
            catch (e) { warn(`需要：${date} のエリア別（${key}）を取得できない（前回分のまま）：${e.message}`); if (e instanceof NotYet) continue; client = null; if (++failed === 2) break areas; }
          }
        } finally { // 途中でやめても、取れたエリアは残す
          const main = days.find(x => x.date === date); if (main && Object.keys(areas).length) { days = mergeDays(days, [tidyAreas({...main, areas}, warn)]); areasGot.push(`${date} ${Object.keys(areas).length}エリア`); }
        }
      }
      days = days.map(x => tidyAreas(x, warn));
      if (fill) await save();
    }
  }
  await save();
  log(`需要：${got.length}日分を取得（${got.join('、') || 'なし'}）、エリア別は${areasGot.join('、') || 'なし'}、${days.length}日分を保持`);
  return {got, days};
}

if (process.argv[1]?.endsWith('fetch-demand.mjs')) {
  const args = process.argv.slice(2), at = args.indexOf('--fill'), fill = at < 0 ? 0 : Number(args.splice(at, 2)[1]), rest = args.filter(a => a !== '--restore-only');
  if (rest.length > 1 || rest[0]?.startsWith('--') || !Number.isInteger(fill) || fill < 0 || fill > 60) { console.error('使い方：node scripts/fetch-demand.mjs [<https://…/>] [--restore-only] [--fill <日数>]'); process.exit(2); }
  await run({base: rest[0] ?? null, restoreOnly: args.includes('--restore-only'), fill});
}
