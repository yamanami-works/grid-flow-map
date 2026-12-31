import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
import {referenceFlowPath,flowBranches} from '../src/flow-path.ts';
import {recordLines,candidateGeometry} from '../src/real-domain.ts';
import {withoutTokyoOverlap} from '../src/tokyo-domain.ts';
import {uniqueAssets} from '../src/regions.ts';
// 2026-11-08 オーナー指示：連系線の表示で北本直流幹線の粒子が消える／新信濃FC 中部側連系線（東清水FCも同じ原因）は値があるのに粒子が出ない。
// 全国・連系線の表示と同じ組み立て（src/real.ts の nationalView・tieView）で、連系線のすべての行に潮流の経路が作れることを確かめる
import {typicalDay} from '../scripts/flow-shape.mjs';// 行が欠けた日でも全部の行で確かめる（保留177-D）
const read=(p:string)=>JSON.parse(readFileSync('public/data/'+p,'utf8'));
const L=(f:string)=>read(f).lines;
const tie=read('tie-flow.json');
const fullDay=(t:any)=>typicalDay(t); // 11行（2026-12-07 保留166 で東清水FC・新信濃FC の行を外した。それまで13行）
const records=fullDay(tie).actual.lines;
const dc=L('tohoku-dc-osm.json');for(const l of dc)if(tie.lineAliases[l.id])l.flowNames=tie.lineAliases[l.id];
const tohoku=L('tohoku-trunk.json'),base=[...tohoku,...dc.filter((l:any)=>!tohoku.some((o:any)=>o.id===l.id))];
const tokyo=L('tokyo-trunk.json'),chubu=L('chubu-trunk.json');
const FC=['tokyo-fc-shinshinano-60hz','tokyo-fc-hida-shinano-dc'];
const national=uniqueAssets([...withoutTokyoOverlap(base,tokyo),...L('hokkaido-hokuto.json'),...withoutTokyoOverlap(tokyo,chubu,new Set(FC)),...chubu,...['hokuriku','kansai','chugoku','shikoku','kyushu'].flatMap(r=>L(r+'-trunk.json'))]);
const tieLines=recordLines(national,records);
test('連系線の全行に、全国・連系線の表示で潮流の経路が作れる（北本を含む。東清水FC の線は重複で外し、新信濃FC の行はなくした。2026-12-07）',()=>{
 assert.ok(records.length>=11,'連系線の行がそろった日がある');
 for(const name of ['北本直流幹線','飛騨信濃直流幹線'])assert.ok(records.some((r:any)=>r.name===name),name+' の行がある');
 // 周波数変換設備（行03）は4変換所の合計なので飛騨信濃直流幹線にだけ当てる。新信濃FC 中部側連系線の行はない（2026-12-07 保留166）
 assert.deepEqual(records.filter((r:any)=>r.id.startsWith('tie-03-')).map((r:any)=>r.name),['飛騨信濃直流幹線']);
 for(const d of tie.days){assert.ok(!d.actual.lines.some((r:any)=>/新信濃FC|東清水FC/.test(r.name)),d.date);assert.ok(!d.capacities.some((c:any)=>/新信濃FC|東清水FC/.test(c.id)),d.date);}
 for(const r of records){
  assert.ok(referenceFlowPath(r,national,false),'全国：'+r.name);
  assert.ok(referenceFlowPath(r,tieLines,false),'連系線：'+r.name);
 }
});
test('連系線の表示には北本直流幹線の名前のない3区間（lineAliases）も入る。全国の線は ID が重ならない',()=>{
 for(const id of ['osm-797840188-250','osm-797840190-250','osm-797840191-250'])assert.ok(tieLines.some(l=>l.id===id),id);
 assert.ok(tieLines.every(l=>records.some((r:any)=>r.voltageKV===l.voltageKV)),'電圧の合わない線は入らない');
 assert.equal(new Set(national.map((l:any)=>l.id)).size,national.length);
 // 名前のない線は flowNames がなければ行名と同じでも拾わない
 const unnamed={...tieLines[0],id:'x',named:false,name:records[0].name,voltageKV:records[0].voltageKV,flowNames:undefined};
 assert.equal(recordLines([unnamed],records).length,0);
 // 名前のある線は candidateGeometry と同じ結果
 for(const r of records)for(const l of candidateGeometry(r,national))assert.ok(tieLines.includes(l),r.name);
});
test('周波数変換設備の中部側の線は、全国の表示でも削らない（分岐の判定は中部表示と同じ）',()=>{
 const chubuView=uniqueAssets([...chubu,...tokyo.filter((l:any)=>FC.includes(l.id))]);
 for(const id of FC)assert.deepEqual(national.find((l:any)=>l.id===id)?.paths,tokyo.find((l:any)=>l.id===id).paths,id);
 for(const r of records.filter((r:any)=>r.id.startsWith('tie-03-')))assert.deepEqual(flowBranches(r,national),flowBranches(r,chubuView),r.name);
});
// 2026-12-07 オーナー指示（保留166）「連系線の表示には東清水変換所のみを表示」「佐久間周波数変換所も同様（周波数変換所を連系線とみなす）」
test('連系線の表示に、東清水変電所（周波数変換所）と佐久間周波数変換所を設備だけ出す（値は当てない）',()=>{
 const src=readFileSync('src/real.ts','utf8');
 const ids=[...src.match(/const FC_TIE_FACILITIES[^;]*/)![0].matchAll(/'([^']+)'/g)].map(m=>m[1]);
 const fac=uniqueAssets([...read('tokyo-trunk.json').facilities,...read('chubu-trunk.json').facilities]);
 assert.deepEqual(ids.map(id=>fac.find((f:any)=>f.id===id)?.name).sort(),['佐久間周波数変換所','東清水変電所','新信濃変換所'].sort());// 新信濃変換所は 2026-12-09（保留169）
 for(const id of ids)assert.equal(fac.find((f:any)=>f.id===id).kind,'converter');
 assert.ok(src.includes('FC_TIE_FACILITIES.has(f.id)'),'tieView で使う');
 // 新信濃変電所は連系線の表示に出さない（2026-12-09 オーナー指示、保留169）：tieView と同じく、連系線の線の端の設備＋FC_TIE_FACILITIES
 const shown=new Set([...tieLines.flatMap((l:any)=>(l.connections??[]).flatMap((c:any)=>c.facilities.map((x:any)=>x.id))),...ids]);
 assert.ok(!shown.has('osm-way-315662839'),'新信濃変電所');assert.ok(shown.has('tokyo-fc-conv-hida-shinano')&&shown.has('tokyo-fc-conv-shinshinano'),'新信濃の変換所2つ');
 // 連系線の行・線に東清水FC の線はない
 assert.ok(!records.some((r:any)=>/東清水FC/.test(r.name)));assert.ok(!national.some((l:any)=>l.id==='tokyo-fc-higashishimizu-60hz'));
});
