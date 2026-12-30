// 9エリア（沖縄を除く）の需要を取得して public/data/demand.json に書く（2026-12-30 保留172 オーナー承認、docs/RULES.md 5節）。
//   node scripts/fetch-demand.mjs [<公開中のサイトの URL（https://…/）>] [--restore-only] [--fill <日数>]
// 1) サイトの URL があれば、公開中のサイトの前回分を読み戻し（data/catalog.json の sha256 と照合）、日ごとに合わせる。
// 2) --restore-only（main への push の配置）なら取得しない。
// 3) 今日・前日と、欠けている（値が48個そろっていない）過去日を1日だけ取得する（1日につき、エリア計と沖縄の2つ）。--fill は手元で最初の30日分をそろえるとき用で、その日数の範囲の欠けを全部取る。
// 4) 取得は全体で120秒を超えたら打ち切る（--fill のときは1日あたり120秒）。再試行なし。取れた日だけ合わせて書き、失敗しても前回分を残して終了コード0（潮流の配置を止めない）。
import {readFile, writeFile, rename} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {session, parseBody} from './fetch-occto.mjs';
import {checkBase} from './restore-flows.mjs';
import {get} from './fetch-nra-status.mjs';
import {unzipSingle, parseDemandCsv, nineAreas, validateDemand, mergeDays, document, stringify, count} from './demand.mjs';

const FILE = 'public/data/demand.json', SD = 'https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/', LIMIT_MS = 120000, SHOWN_DAYS = 30;
const sha256 = b => createHash('sha256').update(b).digest('hex');
const jstIso = d => new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 19) + '+09:00';
const addDays = (date, n) => new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);

/** OCCTO の画面と同じ順に要求する。エリア計は検索（headerInput）で日付を確定してから、沖縄はそのまま、CSV の作成→ダウンロード */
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
  return async function day(date) {
    await (ready ??= open());
    const d = date.replaceAll('-', '/'), base = screen => ({'fwExtention.pathInfo': screen + 'C', 'fwExtention.prgbrh': '0', 'fwExtention.formId': screen + 'P', transitionContextKey: 'DEFAULT', 'fwExtention.actionType': 'reference', spcDay: d, spcDayHdn: d});
    const all = {...base('CC01S010'), searchReqHdn: ''}, h = await root('CC01S010C', all, 'headerInput'); all.spcDayHdn = h.spcDayHdn.value; all.searchReqHdn = h.searchReqHdn.value;
    const a = await csv('CC01S010C', all, 'OKBtn1'), o = await csv('CC01S011C', {...base('CC01S011'), searchReqHdn: '[検索条件]指定日:' + d, areaCdAreaSumNon: '10', tgtAreaHdn: '10'}, 'OKBtn');
    const values = nineAreas(parseDemandCsv(unzipSingle(a), date), parseDemandCsv(unzipSingle(o), date));
    if (!count(values)) throw Error('まだ値がない');
    return {date, retrievedAt: jstIso(new Date()), sha256: {all: sha256(a), okinawa: sha256(o)}, values};
  };
}
/** 取る日：今日・前日と、画面で選べる30日のうち、ないか値が48個そろっていない日（fill=0 なら1日だけ。取れない日が続いてもほかの日が進むよう、30分ごとに順に替える） */
export function targetDays(days, now, fill = 0) {
  const today = jstIso(now).slice(0, 10), first = [today, addDays(today, -1)], set = new Set(days.filter(x => count(x.values) === 48).map(x => x.date));
  const missing = Array.from({length: (fill || SHOWN_DAYS) + 1}, (_, i) => addDays(today, -i)).filter(d => !first.includes(d) && !set.has(d));
  return [...first, ...(fill || !missing.length ? missing : [missing[Math.floor(now.getTime() / 1800000) % missing.length]])];
}

export async function run({base = null, restoreOnly = false, fill = 0, now = new Date(), file = FILE, fetchImpl = fetch, limitMs = LIMIT_MS, wait, log = console.log} = {}) {
  const warn = m => log((process.env.GITHUB_ACTIONS === 'true' ? '::warning::' : '注意：') + m);
  let days = [], before = null;
  try { before = await readFile(file, 'utf8'); days = validateDemand(JSON.parse(before)).days; } catch (e) { if (e.code !== 'ENOENT') warn('手元の需要のファイルが読めない：' + e.message); }
  if (base) {
    try {
      checkBase(base);
      const t = Date.now(), cat = JSON.parse((await get(`${base}data/catalog.json?t=${t}`, {fetchImpl})).toString('utf8')), d = cat?.datasets?.find(x => x?.id === 'demand');
      if (!d) throw Error('サイトのカタログに demand がない（初回）');
      if (d.url !== './data/demand.json' || !/^[0-9a-f]{64}$/.test(d.sha256 ?? '')) throw Error('サイトのカタログの demand の形が違う');
      const bytes = await get(`${base}data/demand.json?t=${t}`, {fetchImpl});
      if (sha256(bytes) !== d.sha256) throw Error('sha256 が一致しない');
      days = mergeDays(days, validateDemand(JSON.parse(bytes.toString('utf8'))).days); log('需要：公開中のサイトの前回分を読み戻した');
    } catch (e) { warn('需要の前回分を読み戻せない：' + e.message); }
  }
  const got = [];
  const save = async () => { if (!days.length) return; const text = stringify(document(days)); if (text !== before) { await writeFile(file + '.tmp', text); await rename(file + '.tmp', file); before = text; } };
  if (!restoreOnly) {
    let limit = AbortSignal.timeout(limitMs), day = null;
    for (const date of targetDays(days, now, fill)) {
      if (fill) limit = AbortSignal.timeout(limitMs);
      if (limit.aborted) { warn('需要：時間の上限で打ち切った（残りは次の回）'); break; }
      day ??= demandFetcher(session({retry: false, userAgent: 'grid-flow-map (demand)', ...(wait ? {wait} : {}), fetchImpl: (u, o) => fetchImpl(u, {...o, signal: AbortSignal.any([o.signal, limit])})}));
      try { days = mergeDays(days, [await day(date)]); got.push(date); if (fill) await save(); }
      catch (e) { day = null; warn(`需要：${date} を取得できない（前回分のまま）：${e.message}`); } // 失敗したらログインからやり直す
    }
  }
  await save();
  log(`需要：${got.length}日分を取得（${got.join('、') || 'なし'}）、${days.length}日分を保持`);
  return {got, days};
}

if (process.argv[1]?.endsWith('fetch-demand.mjs')) {
  const args = process.argv.slice(2), at = args.indexOf('--fill'), fill = at < 0 ? 0 : Number(args.splice(at, 2)[1]), rest = args.filter(a => a !== '--restore-only');
  if (rest.length > 1 || rest[0]?.startsWith('--') || !Number.isInteger(fill) || fill < 0 || fill > 60) { console.error('使い方：node scripts/fetch-demand.mjs [<https://…/>] [--restore-only] [--fill <日数>]'); process.exit(2); }
  await run({base: rest[0] ?? null, restoreOnly: args.includes('--restore-only'), fill});
}
