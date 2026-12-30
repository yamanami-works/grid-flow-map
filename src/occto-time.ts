// 複数の公表元を合わせた日（全国・連系線入り）は、全公表元がそろう最新の時刻（commonLatest）を最新とする。
// 公表のタイミングは地域ごとにずれ、一番進んだ地域の時刻にすると他の地域が欠測になって一部しか流れない（2026-10-04）。
export function latestIndex(snapshot:{commonLatest?:number;actual:{times:string[];lines:{values:(number|null)[]}[]}}){
 if(snapshot.commonLatest!=null)return snapshot.commonLatest;
 for(let i=snapshot.actual.times.length-1;i>=0;i--)
  if(snapshot.actual.lines.some(l=>l.values[i]!==null&&Number.isFinite(l.values[i])))return i;
 return 0;
}
/** 模式図で「最新」として開く時刻（2026-12-30）。需要と連系線は地域内の潮流より約30分遅れて公表されるので、latest から2時間（4コマ）前までの間で、
 * 公表の連系線（推定の線と、その間に値が1つもない＝止まっている線を除く）と需要がすべてそろう最新のコマにする。需要がそろわなければ連系線だけ、それもなければ latest のまま */
export function settledIndex(latest:number,ties:{note?:string;values:(number|null)[]}[],demand:(number|null)[]|null){
 const from=Math.max(0,latest-4),has=(v:number|null|undefined)=>v!=null&&Number.isFinite(v),pub=ties.filter(l=>!/^推定/.test(l.note??'')&&l.values.slice(from,latest+1).some(has));
 if(!pub.length)return latest;
 const find=(ok:(i:number)=>boolean)=>{for(let i=latest;i>=from;i--)if(ok(i)&&pub.every(l=>has(l.values[i])))return i;return null;};
 return find(i=>has(demand?.[i]))??find(()=>true)??latest;
}
