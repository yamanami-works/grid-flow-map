// OCCTO 連系線潮流実績（CA01S070、5分値のCSV）を取得して data/raw/occto-tie-<日付>/<連系線コード>.csv に保存する（取得記録 source.json 付き）。
// 使い方: node scripts/fetch-occto-tie.mjs 2026-10-02 [04,06,07,08,09,10]
// 手順は画面と同じ：検索（headerInput）→ CSV確認（ok：downloadKey と requestToken が返る）→ ダウンロード。2026-10-03「連系線の潮流を進めて」。
// 2026-11-02 セキュリティレビュー E：要求は地域と同じ session()（fetch-occto.mjs。HTTPS だけ・転送は失敗・200番台以外は失敗・要求の間1秒・応答の大きさの上限）。
//   session の再試行は切り（retry:false）、線ごとにログインからやり直す1回の再試行だけにする（1要求あたり最大2回のまま）。
//   CSV は保存の前に tie-csv.mjs で確かめ（見出し・288行・日付と時刻の並び・数字の形）、合わなければその線を失敗にする。
//   保存する文字列（Shift_JIS から変換した UTF-8）と、その文字列から計算する sha256 は以前と同じ。
import {mkdirSync,writeFileSync,existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {session,parseBody} from './fetch-occto.mjs';
import {parseTieCsv} from './tie-csv.mjs';
import {logSafe,plainSafe} from './flow-shape.mjs';
import {warnRows} from './occto-rows.mjs';
const B='https://occtonet3.occto.or.jp/public/dfw/RP11/OCCTO/SD/';
const UA='powerflow-site research (local)';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// 更新日時による省略（2026-12-06 オーナー指示「案Eで進めて」、前日は毎回取る〈「後は推奨で」〉。定期更新の短縮）：
//   CSV の作成（ok）は1線1日ごとに6〜7.5秒かかる。previous（コード→{updated:前回の更新日時, hasLine:前回のその日にその線の値があるか}）を渡すと、
//   検索の応答の更新日時（updDaytime）が前回と同じで、前回の値がある線は ok・ダウンロードを送らず、確認した時刻だけを記録する（unchanged）。
//   関西フェンス（15）は越前嶺南線の推定（関西フェンス−三重東近江線〈地域の実績から計算〉）に使うので省かない。previous は古い日の取り直しにだけ渡す（update-ties.mjs）。
//   OCCTO が過去の値を直したときに更新日時が変わるかは未確認（変わらなければ修正を取りこぼす。オーナーはこの危険を承知で採用）。
export const NEVER_SKIP=new Set(['15']);
/** 前回の更新日時と同じで、前回の値がある線か（省いてよいか） */
export const canSkip=(previous,code,updated)=>!!previous&&!NEVER_SKIP.has(code)&&!!updated&&previous[code]?.updated===updated&&previous[code]?.hasLine===true;
/** 前回の tie-flow.json のその日から previous を作る。hasLine は線の値と運用容量の両方があるとき（欠けた容量を取り直せるように） */
export function previousFor(day){
 if(!day)return {};
 const out={};
 for(const [code,updated] of Object.entries(day.sourceUpdated??{}))out[code]={updated,hasLine:(day.actual?.lines??[]).some(l=>l.id.startsWith(`tie-${code}-`))&&(day.capacities??[]).some(c=>c.id.startsWith(`tie-cap-${code}-`))};
 return out;
}

/** 1日分の連系線 CSV を取得して dir に保存する。fetchImpl・wait はテスト用。previous は上の「更新日時による省略」 */
// 項目ごとの失敗（2026-12-31 保留177-D）：OCCTO が1項目だけ誤り・形違いの応答を返したら、やり直しても同じならその項目だけ飛ばして警告し、ほかの項目を続ける
//   （飛ばした項目は前回の値が残る。scripts/tie-merge.mjs）。通信の失敗と、1項目も確かめられなかったときは今までどおり失敗にする
const itemError=m=>Object.assign(Error(plainSafe(m)),{item:true});
const asItem=f=>{try{return f();}catch(e){e.item=true;throw e;}};
export async function fetchOcctoTie({date,codes=['04','06','07','08','09','10'],dir=`data/raw/occto-tie-${date}`,fetchImpl=fetch,wait=sleep,log=console.log,previous=null}){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date??''))throw Error('usage: <YYYY-MM-DD> [codes]');
 const newSession=()=>session({fetchImpl,wait,retry:false,userAgent:UA,log:()=>{}});
 let request=newSession();
 const json=async(url,body)=>{const bytes=await request(url,body,true);return asItem(()=>{const d=parseBody(bytes);if(!d?.root)throw Error('OCCTO response has no root');return d;});};
 const login=async()=>{await request(B+'LOGIN_login');await request(B+'CA01S070C?fwExtention.pathInfo=CA01S070C&fwExtention.prgbrh=0',{'fwExtention.pathInfo':'MENU'});};
 await login();
 const base={'fwExtention.pathInfo':'CA01S070C','fwExtention.prgbrh':'0','fwExtention.formId':'CA01S070P','transitionContextKey':'DEFAULT'};
 mkdirSync(dir,{recursive:true});
 const prev=existsSync(dir+'/source.json')?JSON.parse(readFileSync(dir+'/source.json','utf8')).files:[];
 const files=[],unchanged=[],failed=[];
 const now=()=>new Date().toISOString().replace(/\.\d+Z/,'Z');
 async function fetchCode(code){
  const day=date.replaceAll('-','/');
  const s=await json(B+'CA01S070C',{...base,'fwExtention.actionType':'reference','fwExtention.actionSubType':'headerInput',tgtRkl:code,spcDay:day});
  if(s.root.errMessage?.length)throw itemError(code+' search: '+JSON.stringify(s.root.errMessage).slice(0,200));
  const h=s.root.bizRoot?.header,form=asItem(()=>({...base,tgtRkl:code,spcDay:day,spcDayHdn:h.spcDayHdn.value,sntkTgtRklCdHdn:h.sntkTgtRklCdHdn.value,searchReqHdn:h.searchReqHdn.value}));
  if(canSkip(previous,code,h.updDaytime?.value)){
   // 前回の取得記録（手元では data/raw が残る）は sha256・retrievedAt を残したまま、確認した時刻と unchanged だけを足す
   const old=prev.find(p=>p.code===code);
   unchanged.push({...(old??{code,name:h.searchReqHdn.value,url:B+'CA01S070C'}),updated:h.updDaytime.value,checkedAt:now(),unchanged:true});
   log(code,logSafe(h.searchReqHdn.value),'unchanged',logSafe(h.updDaytime.value));return;
  }
  const ok=await json(B+'CA01S070C',{...form,'fwExtention.actionType':'reference','fwExtention.actionSubType':'ok'});
  if(ok.root.errMessage?.length)throw itemError(code+' ok: '+JSON.stringify(ok.root.errMessage).slice(0,200));
  const k=asItem(()=>{const k=ok.root.bizRoot.header;return {downloadKey:k.downloadKey.value,requestToken:k.requestToken.value};});
  const buf=await request(B+'CA01S070C',{...form,'fwExtention.actionType':'reference','fwExtention.actionSubType':'download',...k});
  const text=new TextDecoder('shift_jis').decode(buf);
  if(!text.startsWith('連系線,対象日付'))throw itemError(code+' download failed: '+text.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').slice(0,120));
  asItem(()=>parseTieCsv(text,date,code));
  writeFileSync(`${dir}/${code}.csv`,text);
  const retrievedAt=now();
  files.push({code,name:h.searchReqHdn.value,url:B+'CA01S070C',retrievedAt,checkedAt:retrievedAt,updated:h.updDaytime?.value,sha256:createHash('sha256').update(text).digest('hex'),rows:text.trim().split('\n').length-1});
  log(code,logSafe(files.at(-1).name),files.at(-1).rows,'rows');
 }
 // 一時的な失敗（応答の途切れなど）はログインからやり直して1回だけ再試行する
 for(const code of codes){
  try{await fetchCode(code);}catch(e){log(code,'retry:',logSafe(String(e.message).slice(0,100)));request=newSession();await wait(5000);await login();
   try{await fetchCode(code);}catch(e2){if(!e2.item)throw e2;failed.push({code,e:e2});warnRows(`連系線の1項目を取れない（前回の値を残し、ほかの項目を続ける）：${date} ${e2.message}`);}}
  await wait(1500);
 }
 const done=[...files,...unchanged];
 if(!done.length&&failed.length)throw failed[0].e;
 writeFileSync(`${dir}/source.json`,JSON.stringify({purpose:'OCCTO 連系線潮流実績（CA01S070のCSV保存と同じもの）',userAgent:UA,files:[...prev.filter(p=>!done.some(f=>f.code===p.code)),...done]},null,2)+'\n');
 // 省いた件数を残す（OCCTO が過去の値を直したときの取りこぼしを後で調べられるように）
 if(previous)log(date,'取得',files.length,'線・更新日時が同じで省略',unchanged.length,'線');
 return done;
}

if(process.argv[1]?.endsWith('fetch-occto-tie.mjs')){
 const args=process.argv.slice(2),skip=args.includes('--skip-unchanged'),[date,codesArg]=args.filter(a=>a!=='--skip-unchanged');
 // --skip-unchanged：前回の public/data/tie-flow.json のその日から previous を作る（古い日の取り直しだけ。update-ties.mjs）
 let previous=null;
 if(skip){let days=[];try{days=JSON.parse(readFileSync('public/data/tie-flow.json','utf8')).days??[];}catch{}previous=previousFor(days.find(d=>d.date===date));}
 await fetchOcctoTie({date,...(codesArg?{codes:codesArg.split(',')}:{}),previous});
}
