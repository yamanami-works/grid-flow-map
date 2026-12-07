import test from 'node:test';import assert from 'node:assert/strict';import {readFileSync} from 'node:fs';
// 線の重複の検査（2026-12-07 保留166：東清水FC 中部側連系線が駿河東清水線と同じ線だったのに、tests/duplicates.test.ts は設備しか見ていなかった）。docs/RULES.md 3節「同じ設備の重複を作らない」
// 失敗にするのは、電圧が同じ・両端の設備の組が同じ・一方の OSM way がすべてもう一方に含まれる、2本の線（別ファイル・別 ID）。
// 同じ鉄塔に載る別回線は OSM way が同じでも正しい。両端が違えば対象外。両端も同じものは、一次資料（東京PG 設備一覧）で別の区間・回線として載っている組だけを例外に明記する
const PARALLEL:string[][]=[
 ['tokyo-section-27','tokyo-section-28'], // 姉崎線1・2L／3・4L（東京PG 設備一覧の別の区間）
 ['tokyo-section-40','tokyo-section-43','tokyo-section-44'], // 送電線No.40・No.43・No.44（電源線。東京PG 設備一覧の別の区間）
 ['tokyo-section-53','tokyo-section-54'], // 河北線1・2L／3・4L（東京PG 設備一覧の別の区間）
 ['tokyo-section-108','tokyo-section-109'], // 中沢線1・2L／3・4L（東京PG 設備一覧の別の区間）
];
// 限界：一端が設備のない分岐点（shared-node）の線や、一部の区間だけを共有する線（例：2026-12-07 まで新信濃FC 中部側連系線が高根中信線と2区間を共有していた。新信濃分岐に改めて解消）は検出しない
const parallel=(a:string,b:string)=>PARALLEL.some(g=>g.includes(a)&&g.includes(b));
const FILES=['tohoku-trunk','tohoku-dc-osm','hokkaido-hokuto','tokyo-trunk','chubu-trunk','hokuriku-trunk','kansai-trunk','chugoku-trunk','shikoku-trunk','kyushu-trunk'];
const lines=FILES.flatMap(f=>JSON.parse(readFileSync('public/data/'+f+'.json','utf8')).lines.map((l:any)=>({...l,file:f})));
const ends=(l:any)=>[...new Set((l.connections??[]).flatMap((c:any)=>c.facilities.map((x:any)=>x.id)).filter(Boolean))].sort().join('|');
test('同じ電圧・同じ両端で、OSM way が別の線に含まれる線はない（別 ID の重複）',()=>{
 const dup:string[]=[];const by=new Map<string,any[]>();
 for(const l of lines){const e=ends(l);if(!e.includes('|'))continue;const k=l.voltageKV+'#'+e;(by.get(k)??by.set(k,[]).get(k)!).push(l);}
 for(const group of by.values())for(const a of group)for(const b of group){if(a===b||a.id===b.id||parallel(a.id,b.id))continue;
  const wa=a.osmIds.filter((i:number)=>i>0),wb=new Set(b.osmIds.filter((i:number)=>i>0));
  if(wa.length&&wa.every((i:number)=>wb.has(i)))dup.push(`${a.file}:${a.id}（${a.name}） ⊆ ${b.file}:${b.id}（${b.name}）`);}
 assert.deepEqual(dup,[]);
});
