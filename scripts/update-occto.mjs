import {readdir,readFile,rename,writeFile,mkdir,open,unlink} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {windowDates,refreshTargets,checkRegression,publishFile,refreshDays,settleDay} from './occto-publication.mjs';
import {areaFetcher} from './fetch-occto.mjs';
import {logSafe} from './flow-shape.mjs';
const today=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo'}).format(new Date());
async function history(end){
 const allowed=new Set(windowDates(end));
 const files=(await readdir('public/data/occto')).filter(f=>allowed.has(f.replace(/\.json$/,''))).sort().reverse();
 return Promise.all(files.map(f=>readFile('public/data/occto/'+f,'utf8').then(JSON.parse)));
}
async function publish(){
 const days=await history(today());
 await publishFile('public/data/occto-tohoku.json',days);
 console.log('Published',days.length,'days',today());
}
async function refresh(){
 const end=today(),existing=await history(end);
 // 日付をまたいで1つのセッションで取る（ログインは1回、1日の期限180秒。--watch でも実行ごとに作り直す。2026-12-06 定期更新の短縮）
 const fetchDay=areaFetcher({area:'02',allowEmptyCapacity:true,dayTimeoutMs:180000});
 // 今日・前日と、直近30日のうち取得が最も古い2日（手元にない日が先）を取る。ほかの地域・連系線と同じ（2026-11-01 オーナー指示、保留48）
 // 今日と前日の失敗は失敗にし（他の地域と同じ。前日は値が出そろう最初の日）、ほかの日の失敗は飛ばす（2026-10-31 公開残件3-A、保留40 オーナー承認）。飛ばした日は状態（tmp/occto-status.json の skipped）に残す
 return refreshDays(refreshTargets(end,existing).reverse(),async date=>{
  // 運用容量がOCCTO側で未公表（YA000010SW）の日は実績だけ使う。その日に前に取れた運用容量は残す（2026-10-30 オーナー承認 保留33）
  await fetchDay(date);
  const file=`public/data/occto/${date}.json`,prev=existing.find(d=>d.date===date);
  // 線の ID は公表の行の一覧で決める。一覧にない新しい行は運用容量の行の番号を使うので、容量が空の日はその日（なければ直近の日）の容量の入ったファイルを渡す（scripts/tohoku-flow.mjs）
  // その日の表から欠けた行・コマは、その分だけ前回の公表値を残す（settleDay、保留177-D）
  const idDay=prev?.capacities?.length?prev:existing.find(d=>d.capacities?.length);
  execFileSync(process.execPath,['scripts/import-occto.mjs',date,file+'.tmp',...(idDay?[`public/data/occto/${idDay.date}.json`]:[])],{stdio:'inherit',windowsHide:true});
  const next=settleDay('occto-tohoku',JSON.parse(await readFile(file+'.tmp','utf8')),prev);
  checkRegression({days:existing},[next]);await writeFile(file+'.tmp',JSON.stringify(next));await rename(file+'.tmp',file);
 },publish,date=>windowDates(end).slice(0,2).includes(date));
}
async function run(){
 await mkdir('tmp',{recursive:true});
 const lock='tmp/occto-update.lock';
 let handle;
 try {handle=await open(lock,'wx');}
 catch(e){
  if(e.code!=='EEXIST')throw e;
  const pid=Number(await readFile(lock,'utf8'));
  if(!pid)return; // another process is still writing its lock
  try{process.kill(pid,0);return;}catch(error){if(error.code!=='ESRCH')return;}
  await unlink(lock);return run();
 }
 await handle.writeFile(String(process.pid));await handle.close();
 let previous={};
 try{previous=JSON.parse(await readFile('tmp/occto-status.json','utf8'));}catch{}
 const state={state:'checking',lastAttemptAt:new Date().toISOString(),lastSuccessAt:previous.lastSuccessAt??null};
 const save=async()=>{await writeFile('tmp/occto-status.json.tmp',JSON.stringify(state));await rename('tmp/occto-status.json.tmp','tmp/occto-status.json');};
 try{
  await save();const skipped=await refresh();
  state.state='success';state.skipped=skipped;state.lastSuccessAt=new Date().toISOString();
  state.publishedAt=JSON.parse(await readFile('public/data/occto-tohoku.json','utf8')).updatedAt;await save();
 }catch(error){state.state='failed';await save();throw error;}
 finally{await unlink(lock);}
}
if(process.argv.includes('--publish'))await publish(); // repackaging is NOT a source check
else {await run().catch(e=>{if(!process.argv.includes('--watch'))throw e;console.error('Refresh failed; previous data retained:',logSafe(e.message))});if(process.argv.includes('--watch'))setInterval(()=>run().catch(e=>console.error('Refresh failed; previous data retained:',logSafe(e.message))),30*60*1000);}
