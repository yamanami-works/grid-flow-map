import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync,readdirSync,existsSync} from 'node:fs';import {publicCheckout} from './raw-data.mjs';
import {reviewedTokyoDay,needsSignFlip,signUnknown,SIGN_CHECKS} from '../src/tokyo-domain.ts';
// 福島幹線(山)の符号の判定（2026-11-07 オーナー回答 保留81。docs/RULES.md 4節）
const read=(p:string)=>JSON.parse(readFileSync(p,'utf8'));
const L=(name:string,values:(number|null)[],from='新いわき開閉所',to='新福島変電所')=>({name,voltageKV:500,from,to,values});
const c=SIGN_CHECKS[0];
test('判定：並行の東山線が負で山線が正の日だけ、2026-06-30 以降で反転する',()=>{
 assert.equal(SIGN_CHECKS.length,1);assert.equal(c.line,'福島山幹線');assert.match(c.why,/^OCCTOの実績値/);
 assert.equal(needsSignFlip([L('福島山幹線',[2600,2500]),L('福島東幹線山線',[-2100,-2000])],c,'2026-11-06'),true);
 assert.equal(needsSignFlip([L('福島山幹線',[2600,2500]),L('福島東幹線山線',[-2100,-2000])],c,'2026-06-29'),false,'接続変更の前の日');
 assert.equal(needsSignFlip([L('福島山幹線',[-2600]),L('福島東幹線山線',[-2100])],c,'2026-11-06'),false,'OCCTOが直した日（同じ符号）');
 assert.equal(needsSignFlip([L('福島山幹線',[2600]),L('福島東幹線山線',[2100])],c,'2026-11-06'),false,'両方正');
 assert.equal(needsSignFlip([L('福島山幹線',[2600,null]),L('福島東幹線山線',[null,-2000])],c,'2026-11-06'),false,'同じ時刻に両方の値がない');
 assert.equal(needsSignFlip([L('福島山幹線',[2600])],c,'2026-11-06'),false,'並行の線がない');
 // 日の途中で符号が変わり（OCCTO の訂正）、日平均が負なら反転しない。判定は日ごと（docs/RULES.md 4節）で、変わる前の時刻も元の符号のまま
 assert.equal(needsSignFlip([L('福島山幹線',[2600,-2700,-2800]),L('福島東幹線山線',[-2100,-2100,-2100])],c,'2026-12-18'),false,'途中で符号が変わった日');
 // 並行の線の向きの表記が逆なら符号をそろえて比べる
 assert.equal(needsSignFlip([L('福島山幹線',[2600]),L('福島東幹線山線',[2100],'新福島変電所','新いわき開閉所')],c,'2026-11-06'),true);
});
// 判定に使う行がないと向きが逆に出るおそれがある（2026-12-31 オーナー承認、保留177。docs/RULES.md 4節）
test('判定できない日：山線の日平均が正なのに東山線の値がない日だけ、山線を未確認にする',()=>{
 const y=(v:(number|null)[])=>L('福島山幹線',v),e=(v:(number|null)[])=>L('福島東幹線山線',v),d='2026-12-10';
 assert.equal(signUnknown([y([2600])],c,d),true,'行がない');assert.equal(signUnknown([y([2600,null]),e([null,-2100])],c,d),true,'同じ時刻の値がない');
 assert.equal(signUnknown([y([2600]),L('福島東幹線山線',[-2100],'別の設備')],c,d),true,'両端が合わない');
 assert.equal(signUnknown([y([2600]),e([-2100])],c,d),false);assert.equal(signUnknown([y([-2600])],c,d),false,'負なら公表値のまま');
 assert.equal(signUnknown([y([null])],c,d),false);assert.equal(signUnknown([e([-2100])],c,d),false);assert.equal(signUnknown([y([2600])],c,'2026-06-29'),false);
 const row=(name:string,v:number)=>({id:name,name,voltageKV:500,from:'新いわき（開）',to:'新福島',note:'',values:Array(48).fill(v)});
 const src=read('config/occto-rows.json').flows['tokyo-flow'].actual.filter((r:any)=>/^福島(東)?幹線\(山\)$/.test(r[1])).map((r:any)=>({...row(r[1],r[1]==='福島幹線(山)'?2600:-2100),from:r[3],to:r[4]}));assert.equal(src.length,2);
 const day=(lines:any[])=>reviewedTokyoDay({date:d,actual:{times:[],lines},capacities:[]} as any).actual.lines as any[];
 const both=day(src).find(l=>l.name==='福島山幹線');assert.equal(both.values[0],-2600);
 const alone=day(src.filter((r:any)=>r.name==='福島幹線(山)'))[0];assert.ok(alone.values.every((v:any)=>v===null),'0 では埋めない');assert.match(alone.note,/向きを判定できない.*福島東幹線山線/);
});
// 日別のフォルダは Git の管理外で、取得（update-all）か build の prepare-foundation が作る。公開リポジトリの CI の push の実行では test の時点でないので、そのときだけ飛ばす。手元でなければ失敗
test('公開データ：山線の日平均が正・東山線が負の日だけ福島山幹線を反転し注記付き、それ以外の日は元の値・注記なし。ほかの線は変えない',t=>{
 const dir='public/data/tokyo-flow-days';if(!existsSync(dir)&&publicCheckout()){t.skip('日別のフォルダなし（公開リポジトリの push の実行。build の前）');return;}
 let n=0,flipped=0,kept=0;const missing:string[]=[];
 for(const f of readdirSync(dir)){const raw=read(dir+'/'+f);const day=raw.days?.[0]??raw;if(!(day.date>='2026-06-30'))continue;
  const r=reviewedTokyoDay(day),y=r.actual.lines.find((l:any)=>l.name==='福島山幹線'),e=r.actual.lines.find((l:any)=>l.name==='福島東幹線山線');if(!y||!e){missing.push(day.date);continue;}n++;
  const src=day.actual.lines.find((l:any)=>l.name==='福島幹線(山)'&&l.voltageKV===500);
  // 反転するかは、元データから日平均を独立に求めて決める（needsSignFlip と同じ条件：両方の値がある時刻だけ、向きの表記が逆なら符号をそろえる）
  const pe=day.actual.lines.find((l:any)=>l.name==='福島東幹線(山)'&&l.voltageKV===500);assert.ok(src&&pe,`${f}：元データに福島幹線(山)・福島東幹線(山)の500kVの行がない`);
  const sg=pe.from===src.from&&pe.to===src.to?1:pe.from===src.to&&pe.to===src.from?-1:0;
  let sy=0,se=0,k=0;for(let i=0;i<Math.min(src.values.length,pe.values.length);i++){const a=src.values[i],b=pe.values[i];if(a==null||b==null)continue;sy+=a;se+=sg*b;k++;}
  if(sg&&k&&sy>0&&se<0){assert.ok(/符号を反転/.test(y.note),f);assert.deepEqual(y.values,src.values.map((v:number|null)=>v==null?v:-v),f);flipped++;}
  else{assert.ok(!/符号を反転/.test(y.note??''),f);assert.deepEqual(y.values,src.values,f);kept++;}
  assert.ok(!/符号を反転/.test(e.note),f);
  for(const l of r.actual.lines)if(l.name!=='福島山幹線')assert.ok(!/符号を反転/.test(l.note??''),l.name);
 }
 // 公開リポジトリの CI では、潮流が数日分から始まることも、OCCTO の表から行が消えることもある（docs/RULES.md 5節）ので、日数は問わない。手元は20日
 t.diagnostic(`反転した日 ${flipped}・反転しなかった日 ${kept}`);
 const need=publicCheckout()?0:20;assert.ok(n>=need,`日が読めていない ${n}（必要 ${need}、線のない日 ${missing.join('、')||'なし'}）`);
});
