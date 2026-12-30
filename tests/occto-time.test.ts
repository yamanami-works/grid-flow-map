import test from 'node:test';
import assert from 'node:assert/strict';
import {latestIndex,settledIndex} from '../src/occto-time.ts';
test('latest public time skips unpublished slots and accepts zero and reverse flow',()=>{
 const snapshot={actual:{times:['00:00','00:30','01:00','01:30'],lines:[{values:[10,0,null,null]},{values:[null,-20,null,null]}]}};
 assert.equal(latestIndex(snapshot),1);
 snapshot.actual.lines[0].values[2]=0;
 assert.equal(latestIndex(snapshot),2);
});
test('模式図の最新：公表の連系線と需要がそろう時刻。そろわなければ連系線だけ、それもなければ元の時刻',()=>{
 const upTo=(n:number,v=1)=>Array.from({length:48},(_,i)=>i<=n?v:null),tie=(n:number,note='')=>({note,values:upTo(n)});
 assert.equal(settledIndex(33,[tie(32),tie(32),tie(33,'推定：…')],upTo(32)),32);assert.equal(settledIndex(33,[tie(33)],upTo(33)),33);assert.equal(settledIndex(33,[tie(32)],upTo(31)),31);
 assert.equal(settledIndex(33,[tie(32)],null),32,'需要を読めないとき');assert.equal(settledIndex(33,[tie(32)],upTo(20)),32,'需要が止まっているとき');
 assert.equal(settledIndex(33,[tie(20)],upTo(32)),33,'連系線が止まっているとき');assert.equal(settledIndex(0,[tie(-1)],upTo(-1)),0,'日付が替わった直後');
 assert.equal(settledIndex(33,[tie(20),tie(32)],upTo(32)),32,'途中で止まった線は待たない');assert.equal(settledIndex(33,[tie(32),tie(-1)],upTo(32)),32,'その日に値のない線は待たない');assert.equal(settledIndex(33,[tie(32,'')].map(l=>({...l,values:l.values.map(v=>v&&0)})),upTo(32)),32,'0 MW は値あり');
});
