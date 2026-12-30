// 潮流の粒子の塗り：容量不明は止まった粒子（0 MW）も動く粒子も凡例と同じ明るい灰（2026-11-07 オーナー指示）
// 2026-12-30：色決めを src/flow-particle.ts に移した（地図と模式図で共通）。文字列の照合から、結果の照合に変えた
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {particleLook, MAP_PALETTE} from '../src/flow-particle.ts';

const real = readFileSync('src/real.ts', 'utf8');

test('容量不明の粒子は止まっていても凡例と同じ灰（#d3d9de）で塗り、濃い灰 colors.unknown を使わない', () => {
  const edge = {color: '#2f3a44', weight: 6.5};
  assert.deepEqual(particleLook('unknown', true, 4, MAP_PALETTE), {color: '#d3d9de', weight: 4, still: true, edge});
  assert.deepEqual(particleLook('unknown', false, 4, MAP_PALETTE), {color: '#d3d9de', weight: 4, edge});
  // 地図は共通の色決めを使い、凡例の「容量不明」と同じ塗り・縁
  assert.match(real, /particleLook\(usageBand,still,pw,MAP_PALETTE\)/);
  assert.match(real, /FLOW_KEY_DOT\('#d3d9de','2px solid #2f3a44'\)\+'容量不明/);
});
test('地図の粒子：50%未満は白、50〜80%・80〜100%は凡例の色、100%超だけ太く点滅して濃い紫の縁', () => {
  assert.deepEqual(particleLook('low', false, 4, MAP_PALETTE), {color: '#fff', weight: 4});
  assert.deepEqual(particleLook('low', true, 4, MAP_PALETTE), {color: '#fff', weight: 4, still: true});
  assert.deepEqual(particleLook('medium', false, 4, MAP_PALETTE), {color: '#d99a29', weight: 4});
  assert.deepEqual(particleLook('high', false, 4, MAP_PALETTE), {color: '#d95b53', weight: 4});
  assert.deepEqual(particleLook('over', false, 4, MAP_PALETTE), {color: '#8e3fbf', weight: 6, blink: true, edge: {color: '#3d1259', weight: 9}});
});
