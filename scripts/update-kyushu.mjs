import {readFile,writeFile,mkdir,rename} from 'node:fs/promises';
import {areaFetcher} from './fetch-occto.mjs';
import {logSafe} from './flow-shape.mjs';
import {kyushuSnapshot} from './kyushu-flow.mjs';
import {publishFile,windowDates,refetchDates,settleDay} from './occto-publication.mjs';
const read=async p=>JSON.parse((await readFile(p,'utf8')).replace(/^\uFEFF/,''));
const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
await mkdir('tmp',{recursive:true});await mkdir('data/validation',{recursive:true});
let previous={};try{previous=await read('tmp/kyushu-status.json');}catch{}
const status={state:'checking',lastAttemptAt:new Date().toISOString(),lastSuccessAt:previous.lastSuccessAt??null,publishedAt:previous.publishedAt};
const save=async()=>{await writeFile('tmp/kyushu-status.json.tmp',JSON.stringify(status));await rename('tmp/kyushu-status.json.tmp','tmp/kyushu-status.json');};
await save();
try{
 let old=[];try{old=(await read('public/data/kyushu-flow.json')).days;}catch{}
 const days=new Map(old.filter(d=>windowDates(date).includes(d.date)).map(d=>[d.date,d]));
 // Recheck yesterday as well: late publication at midnight must not be frozen.
 // さらに直近30日のうち取得が最も古い日を取り直す（OCCTOの遡及修正。古い日の失敗は全体を止めない）
 const stale=refetchDates(date,[...days.values()]);
 // 日付をまたいで1つのセッションで取る（ログインは1回、1日の期限90秒。2026-12-06 定期更新の短縮）
 const fetchDay=areaFetcher({area:'09',allowEmptyCapacity:true});
 for(const target of [...windowDates(date).slice(0,2),...stale]){try{
  const dir='data/raw/occto-kyushu-'+target;
  await fetchDay(target,dir);
  const source=await read(dir+'/actual.json.source.json');
  // 運用容量がOCCTO側で未公表（YA000010SW）の日は実績だけ使う。取り直しで空になっても、その日に前に取れた運用容量は残す（2026-10-25 オーナー承認 保留23 案B。処理は keepCapacities、保留27）。その日の表から欠けた行・コマは、その分だけ前回の公表値を残す（settleDay、保留177-D）
  days.set(target,settleDay('kyushu-flow',kyushuSnapshot(await read(dir+'/actual.json'),await read(dir+'/capacity.json'),target,source.retrievedAt),days.get(target)));
 }catch(e){if(!stale.includes(target))throw e;console.error('refetch failed',target,logSafe(e.message));}}
 await publishFile('public/data/kyushu-flow.json',[...days.values()].sort((a,b)=>b.date.localeCompare(a.date)));
 status.state='success';status.lastSuccessAt=new Date().toISOString();status.publishedAt=(await read('public/data/kyushu-flow.json')).updatedAt;await save();
}catch(e){status.state='failed';await save();throw e;}
