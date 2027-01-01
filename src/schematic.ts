// 基幹系統 模式図（30分ごとの値）の画面（2026-12-30）。ボタンを押したときだけ読み込む（src/real.ts の openSchematic）。
// 値・接続・設備の情報はすべて host（real.ts）から受け取り、ここでは持たない。配置は src/schematic-layout.ts、決まりは docs/RULES.md 4節「模式図」。
// 図は SVG（動かさない）、粒子は1枚のキャンバス（地図と同じ src/flow-particle.ts）。要素は createElementNS と textContent で作り、データの値を HTML に埋め込まない。
import './schematic.css';
import { chartPath, DEMAND_KEYS, niceScale, type DemandKey, type DemandView } from './demand';
import { band } from './domain';
import { drawParticles, particleLook, FRAME_MS, type DrawItem, type ParticlePalette } from './flow-particle';
import { areaNet, rowDirection, tieDirection } from './schematic-flow';
import { AREAS, LINES, NANPUKU, NODES, TIES, TWO_ROWS, VIEW, isTap, type LayoutEnd, type LayoutLine, type LayoutNode } from './schematic-layout';

export type HostLine = { id: string; name: string; voltageKV: number; bold: boolean; row: { name: string; voltageKV: number; from: string; to: string } | null; mw: number | null; usage: number | null; capacityMW: number | null; total: boolean; estimated: boolean };
export type Picked = { kind: 'line' | 'facility'; id: string };
export interface SchematicHost {
  line(ids: string[]): HostLine | null;
  facility(id: string): { name: string; kind: string; status?: string } | undefined;
  /** 南福光の計算値（北陸→中部が正） */
  nanpuku(): number | null;
  time(): { date: string; dates: string[]; index: number; ready: boolean; can: { prev: boolean; next: boolean }; status: string };
  /** 9エリア合計とエリア別の需要（万kW） */
  demand(): DemandView;
  setIndex(index: number): void;
  step(delta: number): void;
  setDate(date: string): void;
  latest(): void;
  selected(): Picked | null;
  select(p: Picked | null): void;
  close(): void;
}

const X = (x: number) => (x - VIEW.x0) * VIEW.sx, Y = (y: number) => (y - VIEW.y0) * VIEW.sy, HEIGHT = Y(VIEW.y1);
// 暗い背景の色（モックアップ第4版の案B）。粒子だけに色を付け、縁は付けない
const PALETTE: ParticlePalette = { low: '#f4f8fc', medium: '#ffd23f', high: '#ff5a4f', over: '#c884ff', unknown: '#c3ced9' };
const BODY = { normal: '#2f6690', unknown: '#4d5966', none: '#5d6b79', core: '#2b3440' }, TEXT_UNKNOWN = '#d3dde6', BACK = '#0b1119';
const DASH: [number, number] = [4, 17], STILL: [number, number] = [1, 20];
const NUMBER = new Intl.NumberFormat('ja-JP'), mwText = (n: number) => NUMBER.format(Math.abs(Math.round(n))), pctText = (u: number | null) => u === null ? '—' : u.toFixed(1) + '%';
const KIND: Record<string, string> = { substation: '変電所', switchyard: '開閉所', converter: '変換所', plant: '発電所' };

type Attrs = Record<string, string | number | null>;
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs, parent?: Element, text?: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag); set(e, attrs); if (text !== undefined) e.textContent = text; parent?.append(e); return e;
}
function set(e: Element, attrs: Attrs) { for (const [k, v] of Object.entries(attrs)) if (v === null) e.removeAttribute(k); else if (e.getAttribute(k) !== String(v)) e.setAttribute(k, String(v)); }

// ---- 線の形 ----
const at = (e: LayoutEnd): [number, number] => isTap(e) ? [e.x, e.y] : [NODES[e].x, NODES[e].y];
const corners = (l: LayoutLine): [number, number][] => { const p = [at(l.a), ...(l.via ?? []), at(l.b)]; return l.vx === undefined ? p : p.map(q => [l.vx!, q[1]]); };
/** 角を丸めた折れ線（図の単位）。SVG の線と粒子で同じ点を使う */
function rounded(points: [number, number][], r = 9): { x: number; y: number }[] {
  const q = points.map(([x, y]) => ({ x: X(x), y: Y(y) })).filter((a, i, s) => !i || Math.hypot(a.x - s[i - 1].x, a.y - s[i - 1].y) > 0.5), out = [q[0]];
  for (let i = 1; i < q.length - 1; i++) {
    const [a, b, c] = [q[i - 1], q[i], q[i + 1]], la = Math.hypot(b.x - a.x, b.y - a.y), lc = Math.hypot(c.x - b.x, c.y - b.y), k = Math.min(r, la / 2, lc / 2);
    const s = { x: b.x - (b.x - a.x) / la * k, y: b.y - (b.y - a.y) / la * k }, e = { x: b.x + (c.x - b.x) / lc * k, y: b.y + (c.y - b.y) / lc * k };
    for (let j = 0; j <= 5; j++) { const t = j / 5, u = 1 - t; out.push({ x: u * u * s.x + 2 * u * t * b.x + t * t * e.x, y: u * u * s.y + 2 * u * t * b.y + t * t * e.y }); }
  }
  out.push(q[q.length - 1]); return out;
}
/** 数字を置く区間：札に隠れない長さが一番長い、横または縦の区間 */
function numberSpot(l: LayoutLine) {
  const p = corners(l); let k = 1, best = -1;
  for (let i = 1; i < p.length; i++) { const dx = Math.abs(p[i][0] - p[i - 1][0]) * VIEW.sx, dy = Math.abs(p[i][1] - p[i - 1][1]) * VIEW.sy, room = Math.max(dx - (i === 1 ? 32 : 0) - (i === p.length - 1 ? 32 : 0), dx < 2 ? dy - 20 : 0); if (room > best) { best = room; k = i; } }
  const a = p[k - 1], c = p[k], e1 = k === 1 ? 32 : 0, e2 = k === p.length - 1 ? 32 : 0, flat = Math.abs(c[1] - a[1]) * VIEW.sy < Math.abs(c[0] - a[0]) * VIEW.sx;
  return { x: (X(a[0]) + X(c[0])) / 2 + (flat ? Math.sign(c[0] - a[0]) * (e1 - e2) / 2 : 0), y: (Y(a[1]) + Y(c[1])) / 2, angle: Math.atan2(Y(c[1]) - Y(a[1]), X(c[0]) - X(a[0])) * 180 / Math.PI, flat };
}

const endName = (e: LayoutEnd) => isTap(e) ? '分岐点' : NODES[e].label ?? e;
/** 読み上げ用の向き（流れの元→先） */
const ends = (l: LayoutLine, mw: number) => (mw > 0 ? [l.a, l.b] : [l.b, l.a]).map(endName).join('から') + 'へ';
type State = { host: HostLine | null; mw: number | null; usage: number | null };
type LineShape = { layout: LayoutLine; pts: { x: number; y: number }[]; d: string; spot: ReturnType<typeof numberSpot>; box: [number, number, number, number] };
const SHAPES: LineShape[] = LINES.map(layout => {
  const pts = rounded(corners(layout)), xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  return { layout, pts, d: 'M' + pts.map(p => p.x.toFixed(1) + ',' + p.y.toFixed(1)).join('L'), spot: numberSpot(layout), box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
});
type LineEls = { casing: SVGPathElement; body: SVGPathElement; core: SVGPathElement; hit: SVGPathElement; num: SVGGElement; arrow: SVGPathElement; mw: SVGTextElement; pct: SVGTextElement };
/** 連系線の枠の矢印（右向き、中心が原点。長さ96・高さ15.6） */
const TIE_ARROW = 'M-48,-3.3H30V-7.8L48,0L30,7.8V3.3H-48Z';
type TieEls = { frame: SVGRectElement; dir: SVGTextElement; arrow: SVGPathElement; center: string; values: SVGTextElement[]; note: SVGTextElement };
type Panel = { root: HTMLElement; x0: number; width: number; lines: (LineEls | null)[]; nodes: Map<string, { g: SVGGElement; face: SVGRectElement }>; nets: Map<string, SVGTextElement>; demands: Map<string, SVGTextElement>; ties: Map<string, TieEls> };

const HTML = `<header class="sch-head"><div class="sch-title"><h1>基幹系統 模式図（30分ごとの値）</h1><p>OCCTOの公表値をもとにした図です。リアルタイムではなく、OCCTOの画面でもありません</p></div>
<div class="sch-time"><select class="sch-date" aria-label="実績日"></select><span class="sch-seg sch-step" role="group" aria-label="時刻（30分ごと）"><button type="button" class="sch-earlier" aria-label="30分前へ" title="30分前へ（押し続けると続けて戻る）">−</button><b class="sch-clock" aria-live="polite"></b><button type="button" class="sch-later" aria-label="30分後へ" title="30分後へ（押し続けると続けて進む）">＋</button></span><input class="sch-slider" type="range" min="0" max="47" aria-label="時刻（30分ごと）"><button type="button" class="sch-latest" title="需要と連系線もそろっている最新の時刻">最新</button></div>
<div class="sch-demand"><div class="sch-demand-bar" role="group" aria-label="需要（万kW）"></div>
<section id="sch-demand-pop" class="sch-demand-pop" aria-label="需要のグラフ" hidden><div class="sch-pop-head"><h2></h2><button type="button" class="sch-pop-close" aria-label="需要のグラフを閉じる">×</button></div><div class="sch-pop-now"><span></span><strong></strong><i>万kW</i><p></p></div><div class="sch-pop-chart"></div><div class="sch-pop-areas" role="group" aria-label="グラフに出す需要"></div><details><summary>この値について</summary><div></div></details></section></div>
<button type="button" class="sch-back"><svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M2 5l5-2 6 2 5-2v12l-5 2-6-2-5 2zM7 3v12M13 5v12"/></svg>地図に戻る</button>
<div class="sch-tools"><span class="sch-seg" role="group" aria-label="並べ方"><button type="button" data-rows="1">横長</button><button type="button" data-rows="2">2段</button></span><span class="sch-seg" role="group" aria-label="大きさ" title="ホイールでも拡大・縮小できます"><button type="button" class="sch-out" aria-label="縮小">−</button><b class="sch-zoom">100%</b><button type="button" class="sch-in" aria-label="拡大">＋</button><button type="button" class="sch-reset">元に戻す</button></span></div></header>
<p class="sch-status" role="status" hidden></p>
<div class="sch-wrap"><div class="sch-stage"><div class="sch-inner"><div class="sch-flow" aria-hidden="true"><canvas></canvas></div></div></div><button type="button" class="sch-nav sch-prev" aria-label="左の画面へ">‹</button><button type="button" class="sch-nav sch-next" aria-label="右の画面へ">›</button></div>
<footer class="sch-foot"><details open><summary>凡例</summary><ul><li><i style="background:#f4f8fc"></i>50%未満</li><li><i style="background:#ffd23f"></i>50〜80%未満</li><li><i style="background:#ff5a4f"></i>80〜100%</li><li><i style="background:#c884ff"></i>100%超（太く点滅）</li><li><i class="sch-key-gray"></i>潮流だけ公表（運用容量は未確認）</li><li><i class="sch-key-none"></i>潮流の公表なし・欠測</li><li>止まった点＝0 MW</li><li><i class="sch-key-box sch-key-double"></i>開閉所</li><li><i class="sch-key-box"></i>変電所</li><li><i class="sch-key-box sch-key-conv"></i>変換所</li><li>灰色の札＝廃止</li><li>太線＝500kV（北海道は275kV）／細線＝それ以外・直流</li><li>線の数字＝上：潮流MW（▶は向き）、下：使用率（—は運用容量が未確認）</li><li>図の並びは実際の位置ではありません</li></ul></details><p><span class="sch-note">30分ごとの値の図です。リアルタイムではなく、OCCTOの画面でもありません<br></span>出典：OCCTO系統情報サービス（本アプリで加工）、© OpenStreetMap contributors</p></footer>`;

export class SchematicView {
  readonly root: HTMLElement;
  private readonly stage: HTMLElement; private readonly inner: HTMLElement; private readonly canvas: HTMLCanvasElement; private readonly ctx: CanvasRenderingContext2D | null;
  private panels: Panel[] = []; private rows: 1 | 2 = 1; private zoomK = 1; private pos = 0;
  private states: State[] = []; private items: { shape: LineShape; item: DrawItem }[] = [];
  private raf = 0; private last = 0; private readonly start = performance.now(); private moving = 0; private closed = false;
  private readonly slow = matchMedia('(prefers-reduced-motion: reduce)').matches;
  private readonly narrow = matchMedia('(max-width: 760px)');
  private readonly abort = new AbortController(); private readonly resize: ResizeObserver;
  private dates = ''; private opener: SVGElement | null = null;
  private demandKey: DemandKey | null = null; private demandHover: number | null = null; // 開いている需要のグラフと、グラフの上で読んでいる時刻
  constructor(private readonly host: SchematicHost, parent: HTMLElement) {
    this.root = document.createElement('section'); this.root.className = 'schematic'; this.root.setAttribute('aria-label', '基幹系統の模式図'); this.root.innerHTML = HTML; this.makeDemandButtons();
    parent.append(this.root);
    this.stage = this.q('.sch-stage'); this.inner = this.q('.sch-inner'); this.canvas = this.q<HTMLCanvasElement>('canvas'); this.ctx = this.canvas.getContext('2d');
    if (this.narrow.matches) this.q<HTMLDetailsElement>('.sch-foot details').open = false;
    this.bind(); this.build(); this.update();
    this.resize = new ResizeObserver(() => { if (this.narrow.matches && this.rows === 2) this.setRows(1); else this.fit(); }); this.resize.observe(this.stage);
    this.q<HTMLButtonElement>('.sch-back').focus({ preventScroll: true });
  }
  /** 詳細パネルを置く所 */
  get wrap() { return this.q('.sch-wrap'); }
  destroy() { this.closed = true; cancelAnimationFrame(this.raf); this.raf = 0; clearTimeout(this.moving); this.abort.abort(); this.resize.disconnect(); this.root.remove(); }
  private q<T extends HTMLElement = HTMLElement>(s: string) { return this.root.querySelector<T>(s)!; }

  // ---- 図を作る（並べ方が変わったときだけ） ----
  private build() {
    for (const p of this.panels) p.root.remove();
    this.panels = (this.rows === 1 ? [[VIEW.x0, VIEW.x1] as [number, number]] : TWO_ROWS).map(r => this.panel(...r));
    this.root.querySelectorAll<HTMLButtonElement>('[data-rows]').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.rows) === this.rows)));
  }
  private panel(from: number, to: number): Panel {
    const root = document.createElement('div'), x0 = X(from), width = (to - from) * VIEW.sx, viewBox = `${x0} 0 ${width} ${HEIGHT}`; root.className = 'sch-panel'; this.inner.append(root);
    const base = svg('svg', { viewBox, class: 'sch-base', 'aria-hidden': 'true' }, root), top = svg('svg', { viewBox, class: 'sch-top', role: 'group', 'aria-label': '送電線と設備' }, root);
    const inside = (a: number, b: number) => b > x0 && a < x0 + width;
    for (const a of AREAS) svg('polygon', { points: a.shape.map(([x, y]) => X(x) + ',' + Y(y)).join(' '), fill: '#1a2436', stroke: '#46587a', 'stroke-width': 1.2 }, base);
    const hits = svg('g', {}, top), nums = svg('g', { 'pointer-events': 'none' }, top), out: Panel = { root, x0, width, lines: [], nodes: new Map(), nets: new Map(), demands: new Map(), ties: new Map() };
    const line = { fill: 'none', 'stroke-linejoin': 'round' };
    out.lines = SHAPES.map((s, i) => {
      if (!inside(s.box[0], s.box[2])) return null;
      const num = svg('g', {}, nums), label = { stroke: '#101823', 'stroke-width': 3, 'paint-order': 'stroke' };
      return {
        casing: svg('path', { ...line, d: s.d, stroke: BACK }, base), body: svg('path', { ...line, d: s.d }, base), core: svg('path', { ...line, d: s.d, stroke: BODY.core }, base),
        hit: svg('path', { ...line, d: s.d, stroke: 'transparent', 'stroke-width': 18, class: 'sch-hit', tabindex: 0, role: 'button', 'data-line': i }, hits),
        num, arrow: svg('path', { d: 'M-5,-4.5L5.5,0L-5,4.5Z' }, num), mw: svg('text', { ...label, 'font-size': 12, 'font-weight': 600 }, num), pct: svg('text', { ...label, 'font-size': 11.5 }, num),
      };
    });
    for (const [key, n] of Object.entries(NODES)) if (inside(X(n.x) - 45, X(n.x) + 45)) out.nodes.set(key, this.node(key, n, top));
    const fixed = svg('g', { 'pointer-events': 'none' }, top);
    for (const a of AREAS) {
      const x = X(a.at[0]), y = Y(a.at[1]); if (!inside(x, x + 114)) continue;
      svg('rect', { x: x + 14, y, width: 86, height: 24, rx: 5, fill: '#2f6fc0' }, fixed); svg('text', { x: x + 57, y: y + 17.5, 'font-size': 16, 'font-weight': 700, fill: '#fff', 'text-anchor': 'middle' }, fixed, a.name);
      svg('text', { x: x + 57, y: y + 39, 'font-size': 11, fill: '#9fc3e6', 'text-anchor': 'middle' }, fixed, '連系線の差引');
      out.nets.set(a.name, svg('text', { x: x + 57, y: y + 55, 'font-size': 14, 'font-weight': 600, fill: '#fff', 'text-anchor': 'middle' }, fixed));
      out.demands.set(a.name, svg('text', { class: 'sch-area-demand', x: x + 57, y: y + 73, 'font-size': 14, 'font-weight': 600, fill: '#a9d6fb', 'text-anchor': 'middle' }, fixed)); // スマホだけ。PC は上のバーに出す
    }
    for (const t of TIES) {
      const x = X(t.at[0]), y = Y(t.at[1]), w = 119; if (!inside(x, x + w)) continue;
      const frame = svg('rect', { x, y, width: w, rx: 5, fill: '#0a0f16', 'stroke-width': 1.6 }, fixed);
      for (const [name, at, anchor] of [[t.left, x + 8, 'start'], [t.right, x + w - 8, 'end']] as const) svg('text', { x: at, y: y + 16, 'font-size': 13, 'font-weight': 700, fill: '#cfe3f7', 'text-anchor': anchor }, fixed, name);
      const arrow = svg('path', { d: TIE_ARROW, role: 'img', display: 'none' }, fixed), center = `translate(${x + w / 2},${y + 27.3})`; // 左右の名前をつなぐ矢印
      const dir = svg('text', { x: x + w / 2, y: y + 33, 'font-size': 12.5, 'font-weight': 600, 'text-anchor': 'middle' }, fixed);
      const values = ['潮流', '運用容量', '使用率'].map((k, i) => { svg('text', { x: x + 6, y: y + 50 + i * 16, 'font-size': 11.5, fill: '#86b4de' }, fixed, k); return svg('text', { x: x + w - 6, y: y + 50 + i * 16, 'font-size': i ? 12.5 : 15, 'font-weight': 700, fill: i ? '#e6eef6' : '#fff', 'text-anchor': 'end' }, fixed); });
      out.ties.set(t.line, { frame, dir, arrow, center, values, note: svg('text', { x: x + w / 2, y: y + 97, 'font-size': 11, fill: '#ffcf70', 'text-anchor': 'middle' }, fixed) });
    }
    return out;
  }
  private node(key: string, n: LayoutNode, parent: Element) {
    const f = this.host.facility(n.ids[0]), tag = { n: '原', f: '火', h: '水', s: '', c: '' }[n.shape], conv = n.shape === 'c', w = n.wide ? 84 : conv ? 66 : 64, h = conv ? 27 : 20, x = X(n.x) - w / 2, y = Y(n.y) - h / 2, label = n.label ?? key;
    const names = n.ids.map(id => this.host.facility(id)).filter(q => !!q).map(q => q.name + '（' + (KIND[q.kind] ?? q.kind) + '）').join('、');
    const g = svg('g', { class: 'sch-hit sch-node', tabindex: 0, role: 'button', 'data-node': key, 'aria-label': names || label }, parent); svg('title', {}, g, names || label);
    if (f?.kind === 'switchyard') svg('rect', { x: x - 3.5, y: y - 3.5, width: w + 7, height: h + 7, rx: 6.5, fill: BACK, stroke: '#eef3f7', 'stroke-width': 1.8 }, g);
    const face = svg('rect', { x, y, width: w, height: h, rx: 4, fill: f?.status === '廃止' ? '#8d98a3' : tag ? '#a9d4f5' : conv ? '#fff' : '#eef3f7', stroke: conv ? '#ffb347' : BACK, 'stroke-width': conv ? 2.5 : 1 }, g);
    if (tag) { svg('rect', { x, y, width: 15, height: h, rx: 4, fill: { 原: '#7a3fa0', 火: '#a8481f', 水: '#1f5fa8' }[tag]! }, g); svg('text', { x: x + 7.5, y: y + 14.5, 'font-size': 11, fill: '#fff', 'text-anchor': 'middle', 'font-weight': 700 }, g, tag); }
    const size = Math.min(13.5, (w - (tag ? 17 : 4)) / label.replace(/[()]/g, '').length);
    svg('text', { x: tag ? x + 15 + (w - 15) / 2 : X(n.x), y: Y(n.y) + size * 0.36, 'font-size': size, fill: '#101823', 'text-anchor': 'middle', 'font-weight': 600 }, g, label);
    return { g, face };
  }

  // ---- 値を入れる（時刻・潮流が変わるたび） ----
  update() {
    const names = (e: LayoutEnd) => isTap(e) ? [] : NODES[e].ids.map(id => this.host.facility(id)?.name ?? '').filter(Boolean);
    this.states = LINES.map(l => {
      const host = this.host.line(l.ids), dir = host?.row && host.mw !== null ? rowDirection(host.row, names(l.a), names(l.b)) : null;
      // 行の両端が図の両端と結び付かないときは、向きを推測せず「未確認」にする
      return { host, mw: host && host.mw !== null && dir ? host.mw * dir || 0 : null, usage: host?.usage ?? null };
    });
    const byId = new Map(LINES.flatMap((l, i) => l.ids.map(id => [id, this.states[i]] as const))), calc = this.host.nanpuku();
    const value = (id: string) => id === NANPUKU ? calc : byId.get(id)?.mw ?? null, guessed = (id: string) => id === NANPUKU || !!byId.get(id)?.host?.estimated;
    this.items = [];
    SHAPES.forEach((shape, i) => {
      const { host, mw, usage } = this.states[i], b = mw === null ? 'unknown' : band(usage), wide = host?.bold ? 6.5 : 3.7, width = b === 'over' ? wide + 2 : wide, gray = b === 'unknown';
      if (mw !== null) this.items.push({ shape, item: { pts: mw < 0 ? [...shape.pts].reverse() : shape.pts, p: particleLook(b, mw === 0, wide * 0.8, PALETTE) } });
      const prefix = host?.total ? '計 ' : host?.estimated ? '推定 ' : '', text = mw === null ? '' : prefix + mwText(mw), tw = text.length * 6.6 + 13 + prefix.length * 5, color = gray ? TEXT_UNKNOWN : PALETTE[b];
      let { x, y } = shape.spot; if (shape.layout.num) { x = X(shape.layout.num[0]); y = Y(shape.layout.num[1]); } else if (shape.spot.flat) { y -= 27; x -= tw / 2; } else { x += 8; y -= 6.5; }
      const angle = shape.spot.angle + (mw !== null && mw < 0 ? 180 : 0);
      const label = `${host?.name ?? '線'}、${mw === null ? '潮流は未確認' : prefix + mwText(mw) + 'MW、' + (mw === 0 ? '' : ends(shape.layout, mw) + '、') + '使用率は' + (usage === null ? '未確認' : pctText(usage))}`;
      for (const p of this.panels) {
        const e = p.lines[i]; if (!e) continue;
        set(e.casing, { 'stroke-width': width + 4 }); set(e.body, { 'stroke-width': width, stroke: mw === null ? BODY.none : gray ? BODY.unknown : BODY.normal }); set(e.core, { 'stroke-width': width * 0.45, visibility: mw === null ? 'visible' : 'hidden' });
        set(e.hit, { 'aria-label': label }); set(e.num, { visibility: mw === null ? 'hidden' : 'visible' }); if (mw === null) continue;
        set(e.arrow, { transform: `translate(${x + 5},${y})rotate(${angle})`, fill: color, display: mw === 0 ? 'none' : null });
        set(e.mw, { x: x + 13, y: y + 4.3, fill: color }); set(e.pct, { x: x + 13, y: y + 17, fill: color }); e.mw.textContent = text; e.pct.textContent = pctText(usage);
      }
    });
    for (const a of AREAS) {
      const net = areaNet(a.ties, value), text = net === null ? '未確認' : (a.ties.some(([id]) => guessed(id)) ? '推定 ' : '') + (net >= 0 ? '受電 ' : '送電 ') + mwText(net) + ' MW';
      for (const p of this.panels) { const e = p.nets.get(a.name); if (e) e.textContent = text; }
    }
    for (const t of TIES) {
      const s = byId.get(t.line), mw = value(t.line), usage = t.line === NANPUKU || mw === null ? null : s?.usage ?? null, cap = t.line === NANPUKU || mw === null ? null : s?.host?.capacityMW ?? null;
      const color = usage === null ? null : PALETTE[band(usage)], note = t.note ?? (t.line === NANPUKU ? '計算値' : guessed(t.line) ? '推定' : '');
      const way = tieDirection(t, mw), flows = way === 'right' || way === 'left', label = way === 'right' ? `${t.left}から${t.right}へ` : way === 'left' ? `${t.right}から${t.left}へ` : null;
      for (const p of this.panels) {
        const e = p.ties.get(t.line); if (!e) continue;
        set(e.frame, { height: note ? 103 : 88, stroke: color ?? '#5b6c7f' }); set(e.dir, { fill: color ?? '#d6e0ea' }); e.dir.textContent = flows ? '' : way === 'none' ? '流れなし' : '未確認';
        set(e.arrow, { display: flows ? null : 'none', fill: color ?? '#d6e0ea', transform: e.center + (way === 'left' ? 'rotate(180)' : ''), 'aria-label': label }); // 矢印と文字は、どちらか片方だけ
        e.note.textContent = note;
        [mw === null ? '未確認' : mwText(mw), cap === null ? '未確認' : mwText(cap), pctText(usage)].forEach((v, i) => { e.values[i].textContent = v; });
      }
    }
    this.updateTime(); this.updateSelection(); this.paint(); this.loop();
  }
  updateTime() {
    const t = this.host.time(), select = this.q<HTMLSelectElement>('.sch-date'), key = t.dates.join();
    if (key !== this.dates) { this.dates = key; select.replaceChildren(...t.dates.map(d => new Option(d.replaceAll('-', '/'), d))); }
    if (select.value !== t.date) select.value = t.date;
    const clock = this.q('.sch-clock'), text = String(t.index >> 1).padStart(2, '0') + ':' + (t.index % 2 ? '30' : '00'); if (clock.textContent !== text) clock.textContent = text;
    const slider = this.q<HTMLInputElement>('.sch-slider'); slider.value = String(t.index); slider.setAttribute('aria-valuetext', text); slider.disabled = !t.ready;
    this.q<HTMLButtonElement>('.sch-earlier').disabled = !t.can.prev; this.q<HTMLButtonElement>('.sch-later').disabled = !t.can.next;
    this.updateDemand();
    const status = this.q('.sch-status'); if (status.textContent !== t.status) status.textContent = t.status; status.hidden = !t.status;
  }
  // ---- 需要 ----
  /** 合計と9エリアのボタン：上のバー（スマホは合計だけ）と、窓の中（スマホだけ） */
  private makeDemandButtons() {
    const el = (tag: string, parent: HTMLElement, text = '') => { const e = document.createElement(tag); e.textContent = text; parent.append(e); return e; };
    for (const [key, name] of DEMAND_KEYS) {
      const bar = el('button', this.q('.sch-demand-bar')) as HTMLButtonElement, pick = el('button', this.q('.sch-pop-areas')) as HTMLButtonElement;
      for (const b of [bar, pick]) { b.type = 'button'; b.dataset.demand = key; }
      bar.title = '押すと、その日の需要のグラフを表示'; bar.setAttribute('aria-controls', 'sch-demand-pop');
      const label = el('small', bar, key === 'total' ? '9エリア' : name); if (key === 'total') { el('span', label, '合計'); el('em', label, '需要'); } // スマホは「9エリア需要」
      el('b', bar); if (key === 'total') el('i', bar, '万kW');
      el('span', pick, name); el('b', pick);
    }
  }
  private buttons(sel: string) { return Array.from(this.root.querySelectorAll<HTMLElement>(sel)); }
  /** 枠は作り直さず値だけを替える（ボタンのフォーカスと「この値について」の開閉を保つ） */
  private updateDemand() {
    const d = this.host.demand();
    for (const item of d.items) {
      const text = item.value === null ? '未確認' : NUMBER.format(item.value);
      for (const b of this.buttons(`[data-demand="${item.key}"]`)) { const v = b.querySelector('b')!; if (v.textContent !== text) v.textContent = text; v.classList.toggle('sch-unknown', item.value === null); const unit = b.querySelector('i'); if (unit) unit.hidden = item.value === null; }
      for (const p of this.panels) { const e = p.demands.get(item.name); if (e) e.textContent = item.value === null ? '需要 未確認' : `需要 ${text} 万kW`; }
    }
    this.drawDemand(d);
  }
  private drawDemand(d = this.host.demand()) {
    const key = this.demandKey, item = d.items.find(x => x.key === key), pop = this.q('.sch-demand-pop');
    for (const b of this.buttons('[data-demand]')) { const on = b.dataset.demand === key; if (b.closest('.sch-demand-bar')) b.setAttribute('aria-expanded', String(this.narrow.matches ? key !== null : on)); else b.setAttribute('aria-pressed', String(on)); } // スマホのバーは合計だけなので、窓が開いているかを示す
    if (!item) return;
    const i = this.demandHover ?? d.index, v = item.values[i] ?? null, clock = (i: number) => String(i >> 1).padStart(2, '0') + ':' + (i % 2 ? '30' : '00'), known = item.values.filter((n): n is number => n !== null), max = Math.max(...known), min = Math.min(...known);
    pop.querySelector('h2')!.textContent = `${item.name}${key === 'total' ? '' : 'エリア'}の需要　${d.date.replaceAll('-', '/')}`;
    pop.querySelector('.sch-pop-now span')!.textContent = clock(i); pop.querySelector('.sch-pop-now strong')!.textContent = v === null ? '未確認' : NUMBER.format(v); pop.querySelector<HTMLElement>('.sch-pop-now i')!.hidden = v === null;
    const range = known.length ? [`最大 ${NUMBER.format(max)}（${clock(item.values.indexOf(max))}）`, `最小 ${NUMBER.format(min)}（${clock(item.values.indexOf(min))}）`] : [];
    pop.querySelector('.sch-pop-now p')!.textContent = range.join('\n');
    const note = pop.querySelector('details div')!; if (note.textContent !== item.lines.join('')) note.replaceChildren(...item.lines.map(t => { const p = document.createElement('p'); p.textContent = t; return p; }));
    const box = pop.querySelector<HTMLElement>('.sch-pop-chart')!, W = box.clientWidth, H = box.clientHeight; if (!W || !H) return;
    const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${item.name}の需要のグラフ。${range.join('、') || '値は未確認'}` }), left = 46, right = W - 14, top = 8, bottom = H - 22;
    const x = (i: number) => left + (right - left) * i / 48;
    for (let h = 0; h <= 24; h += W < 400 ? 6 : 3) svg('text', { x: x(h * 2), y: H - 5, 'text-anchor': 'middle' }, g, h + '時');
    svg('path', { d: `M${x(i).toFixed(1)} ${top}V${bottom}`, stroke: '#ffe27a', 'stroke-dasharray': '3 3' }, g);
    if (known.length) {
      const { lo, hi, step } = niceScale(min, max), y = (n: number) => top + (bottom - top) * (hi - n) / (hi - lo);
      for (let n = lo; n <= hi; n += step) {
        svg('path', { d: `M${left} ${y(n).toFixed(1)}H${right}`, stroke: '#28405a' }, g);
        svg('text', { x: left - 6, y: y(n) + 4, 'text-anchor': 'end' }, g, NUMBER.format(n));
      }
      svg('path', { d: chartPath(item.values, x, y), fill: 'none', stroke: '#5fb4ff', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, g);
      if (v !== null) svg('circle', { cx: x(i), cy: y(v), r: 5, fill: '#ffe27a', stroke: '#0f2134', 'stroke-width': 2 }, g);
    } else svg('text', { x: (left + right) / 2, y: (top + bottom) / 2, 'text-anchor': 'middle', class: 'sch-pop-none' }, g, 'この日の値は、まだ公表されていないか、取得できていません');
    box.replaceChildren(g);
  }
  /** 窓の位置（押したボタンの下。右にはみ出さない）と、画面に収まる高さ */
  private placeDemand() {
    if (!this.demandKey) return;
    const pop = this.q('.sch-demand-pop'), bar = this.q('.sch-demand-bar'), b = this.buttons('.sch-demand-bar [data-demand]').find(b => b.dataset.demand === this.demandKey)!;
    pop.style.left = this.narrow.matches ? '' : Math.max(0, Math.min(b.offsetLeft, bar.offsetWidth - pop.offsetWidth)) + 'px';
    pop.style.maxHeight = Math.max(160, window.innerHeight - pop.getBoundingClientRect().top - 8) + 'px';
  }
  private showDemand(key: DemandKey | null, focus = false) {
    const old = this.demandKey; if (key === old) return;
    this.demandKey = key; this.demandHover = null; this.q('.sch-demand-pop').hidden = !key;
    if (key) this.placeDemand();
    this.drawDemand();
    if (!focus || !old) return;
    const shown = this.buttons('.sch-demand-bar [data-demand]').filter(b => b.offsetWidth); (shown.find(b => b.dataset.demand === old) ?? shown[0])?.focus(); // スマホのバーは合計だけ
  }
  updateSelection() {
    const s = this.host.selected();
    if (!s && this.opener) { this.opener.focus({ preventScroll: true }); this.opener = null; } // キーボードで開いた詳細を閉じたら元の線・設備へ戻る
    for (const p of this.panels) {
      p.lines.forEach((e, i) => e?.hit.classList.toggle('sch-on', s?.kind === 'line' && LINES[i].ids.includes(s.id)));
      for (const [key, e] of p.nodes) e.g.classList.toggle('sch-on', s?.kind === 'facility' && NODES[key].ids.includes(s.id));
    }
  }

  // ---- 粒子 ----
  /** 画面に見えている範囲だけを描く。キャンバスは画面と同じ大きさで、図と一緒には動かさない */
  private paint(t = performance.now()) {
    const ctx = this.ctx; if (!ctx || this.closed) return; this.last = t;
    const dpr = Math.min(window.devicePixelRatio || 1, 2), w = Math.min(this.stage.clientWidth, this.inner.offsetWidth), h = Math.min(this.stage.clientHeight, this.inner.offsetHeight), cw = Math.round(w * dpr), ch = Math.round(h * dpr);
    if (this.canvas.width !== cw || this.canvas.height !== ch) { this.canvas.width = cw; this.canvas.height = ch; this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px'; }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cw, ch);
    const o = this.canvas.getBoundingClientRect();
    for (const p of this.panels) {
      const r = p.root.getBoundingClientRect(), k = r.width / p.width; if (!(k > 0)) continue;
      const left = p.x0 + Math.max(0, o.left - r.left) / k, top = Math.max(0, o.top - r.top) / k, right = p.x0 + Math.min(p.width, (o.left + w - r.left) / k), bottom = Math.min(HEIGHT, (o.top + h - r.top) / k); if (right <= left || bottom <= top) continue;
      const seen = this.items.filter(({ shape: { box } }) => box[2] > left - 10 && box[0] < right + 10 && box[3] > top - 10 && box[1] < bottom + 10).map(x => x.item);
      ctx.save(); ctx.setTransform(k * dpr, 0, 0, k * dpr, (r.left - o.left - p.x0 * k) * dpr, (r.top - o.top) * dpr); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
      drawParticles(ctx, seen.filter(x => !x.p.still), t - this.start, this.slow, DASH); drawParticles(ctx, seen.filter(x => x.p.still), 0, this.slow, STILL); ctx.restore();
    }
  }
  private loop() {
    if (this.raf || this.closed || document.hidden || this.moving) return;
    const step = (t: number) => { this.raf = 0; if (this.closed || document.hidden || this.moving) return; if (t - this.last >= FRAME_MS) this.paint(t); if (this.items.some(x => !x.item.p.still)) this.raf = requestAnimationFrame(step); };
    this.raf = requestAnimationFrame(step);
  }
  /** 動かしている間は粒子を隠し、止まったら描き直す（地図と同じ） */
  private moved() {
    this.canvas.style.visibility = 'hidden'; clearTimeout(this.moving);
    this.moving = window.setTimeout(() => { this.moving = 0; if (this.closed) return; this.paint(); this.canvas.style.visibility = ''; this.loop(); }, 120);
  }

  // ---- 大きさと移動：横長は高さ、2段は幅に合わせた大きさが 100%。縮小は全体が入るまで、拡大は4倍まで ----
  private sizes(): [number, number][] {
    const W = this.stage.clientWidth, H = this.stage.clientHeight - 18, ratio = this.panels.map(p => p.width / HEIGHT);
    return this.rows === 1 ? ratio.map(r => [Math.max(H, 560) * r, Math.max(H, 560)]) : ratio.map(r => { const w = Math.min(W, H / 2 * r); return [w, w / r]; });
  }
  private fit(keep = true) {
    if (!this.stage.clientWidth) return;
    const size = this.sizes(), min = this.rows === 1 ? Math.min(1, this.stage.clientWidth / size[0][0]) : 1;
    this.zoomK = Math.min(4, Math.max(min, this.zoomK));
    this.panels.forEach((p, i) => { p.root.style.width = size[i][0] * this.zoomK + 'px'; p.root.style.height = size[i][1] * this.zoomK + 'px'; });
    this.inner.style.marginTop = Math.max(0, (this.stage.clientHeight - 18 - size.reduce((s, x) => s + x[1] * this.zoomK, 0)) / 2) + 'px';
    this.q('.sch-zoom').textContent = Math.round(this.zoomK * 100) + '%';
    if (keep && this.rows === 1) this.stage.scrollLeft = this.pos * (this.stage.scrollWidth - this.stage.clientWidth);
    this.nav(); this.moved();
  }
  private setRows(rows: 1 | 2) { if (rows === this.rows) return; this.rows = rows; this.zoomK = 1; this.build(); this.update(); this.fit(); }
  private zoom(k: number, cx?: number, cy?: number) {
    const box = this.stage.getBoundingClientRect(), x = cx ?? box.left + box.width / 2, y = cy ?? box.top + box.height / 2;
    const p = this.panels.find(p => { const r = p.root.getBoundingClientRect(); return y >= r.top && y <= r.bottom; }) ?? this.panels[0], r = p.root.getBoundingClientRect(), fx = (x - r.left) / r.width, fy = (y - r.top) / r.height, old = this.zoomK;
    this.zoomK *= k; this.fit(false); if (this.zoomK === old) return;
    const n = p.root.getBoundingClientRect(); this.stage.scrollLeft += n.left + fx * n.width - x; this.stage.scrollTop += n.top + fy * n.height - y; this.nav();
  }
  private nav() { const s = this.stage, more = s.scrollWidth > s.clientWidth + 20; this.q('.sch-prev').hidden = !more || s.scrollLeft < 20; this.q('.sch-next').hidden = !more || s.scrollLeft > s.scrollWidth - s.clientWidth - 20; }
  private go(d: 1 | -1) {
    const s = this.stage, max = s.scrollWidth - s.clientWidth, n = Math.max(2, Math.ceil(s.scrollWidth / s.clientWidth)), stops = Array.from({ length: n }, (_, i) => i * max / (n - 1)), x = s.scrollLeft;
    const to = d > 0 ? stops.find(v => v > x + 20) : stops.filter(v => v < x - 20).pop(); if (to !== undefined) s.scrollTo({ left: to, behavior: this.slow ? 'auto' : 'smooth' });
  }

  // ---- 操作 ----
  /** 時刻の −・＋：1回押すと30分、押し続けると続けて動く */
  private stepper(sel: string, delta: number) {
    const b = this.q<HTMLButtonElement>(sel), signal = this.abort.signal; let timer = 0, held = false;
    const stop = () => { clearTimeout(timer); timer = 0; }, run = () => { if (b.disabled) { stop(); return; } held = true; this.host.step(delta); if (b.disabled) stop(); else timer = window.setTimeout(run, 150); }; // 日をまたいで読み込み中になったら止める（離した合図が届かないことがある）
    b.addEventListener('pointerdown', e => { held = false; stop(); if (e.button === 0) timer = window.setTimeout(run, 450); }, { signal });
    for (const t of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(t, stop, { signal }); b.addEventListener('pointerleave', stop, { signal }); signal.addEventListener('abort', stop);
    b.addEventListener('click', e => { if (held && e.detail) { held = false; return; } this.host.step(delta); }, { signal });
  }
  private bind() {
    const s = this.stage, signal = this.abort.signal, on = (sel: string, f: () => void) => this.q(sel).addEventListener('click', f, { signal });
    on('.sch-back', () => this.host.close()); on('.sch-latest', () => this.host.latest()); on('.sch-prev', () => this.go(-1)); on('.sch-next', () => this.go(1));
    on('.sch-in', () => this.zoom(1.25)); on('.sch-out', () => this.zoom(0.8)); on('.sch-reset', () => this.zoom(1 / this.zoomK));
    on('[data-rows="1"]', () => this.setRows(1)); on('[data-rows="2"]', () => this.setRows(2));
    // 需要：バーのボタンは開く・閉じる、窓の中のボタン（スマホ）は切り替えるだけ。開いたまま日付と時刻を動かせる
    for (const b of this.buttons('[data-demand]')) b.addEventListener('click', () => { const key = b.dataset.demand as DemandKey; this.showDemand(b.closest('.sch-demand-bar') && (this.narrow.matches ? this.demandKey : this.demandKey === key) ? null : key); }, { signal });
    on('.sch-pop-close', () => this.showDemand(null, true));
    document.addEventListener('pointerdown', e => { if (e.target instanceof Element && !e.target.closest('.sch-demand,.sch-time')) this.showDemand(null); }, { signal });
    const chart = this.q('.sch-pop-chart'), hover = (i: number | null) => { if (i !== this.demandHover) { this.demandHover = i; this.drawDemand(); } };
    for (const t of ['pointerdown', 'pointermove'] as const) chart.addEventListener(t, e => { const r = chart.getBoundingClientRect(); hover(Math.max(0, Math.min(47, Math.round((e.clientX - r.left - 46) / (r.width - 60) * 48)))); }, { signal });
    for (const t of ['pointerleave', 'pointercancel']) chart.addEventListener(t, () => hover(null), { signal });
    window.addEventListener('resize', () => { this.placeDemand(); this.drawDemand(); }, { signal });
    this.q('.sch-slider').addEventListener('input', e => this.host.setIndex(Number((e.target as HTMLInputElement).value)), { signal });
    this.stepper('.sch-earlier', -1); this.stepper('.sch-later', 1);
    this.q('.sch-date').addEventListener('change', e => this.host.setDate((e.target as HTMLSelectElement).value), { signal });
    const pick = (target: EventTarget | null) => {
      const e = target instanceof Element ? target.closest<SVGElement>('.sch-hit') : null; if (!e) { this.host.select(null); return; }
      if (e.dataset.node) this.host.select({ kind: 'facility', id: NODES[e.dataset.node].ids[0] });
      else { const i = Number(e.dataset.line); this.host.select({ kind: 'line', id: this.states[i]?.host?.id ?? LINES[i].ids[0] }); }
    };
    let drag: { x: number; y: number; l: number; t: number } | null = null, dragged = false;
    s.addEventListener('click', e => { if (dragged) { dragged = false; return; } pick(e.target); }, { signal });
    s.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target instanceof Element && e.target.closest('.sch-hit')) { e.preventDefault(); const from = e.target.closest<SVGElement>('.sch-hit'); pick(e.target); this.opener = from; this.wrap.querySelector<HTMLElement>('#detail button')?.focus(); } }, { signal });
    s.addEventListener('pointerdown', e => { dragged = false; const r = s.getBoundingClientRect(); if (e.pointerType === 'mouse' && e.button === 0 && e.clientX < r.left + s.clientWidth && e.clientY < r.top + s.clientHeight) drag = { x: e.clientX, y: e.clientY, l: s.scrollLeft, t: s.scrollTop }; }, { signal });
    window.addEventListener('pointermove', e => { if (!drag) return; if (!dragged && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4) { dragged = true; s.classList.add('sch-drag'); } if (dragged) { s.scrollLeft = drag.l - (e.clientX - drag.x); s.scrollTop = drag.t - (e.clientY - drag.y); } }, { signal });
    window.addEventListener('pointerup', () => { drag = null; s.classList.remove('sch-drag'); setTimeout(() => { dragged = false; }, 0); }, { signal });
    s.addEventListener('scroll', () => { const max = s.scrollWidth - s.clientWidth; if (this.rows === 1 && max > 0) this.pos = s.scrollLeft / max; this.nav(); this.moved(); }, { signal, passive: true });
    s.addEventListener('wheel', e => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return; e.preventDefault(); this.zoom(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.0015)), e.clientX, e.clientY); }, { signal, passive: false });
    // 2本指で拡大・縮小（1本指は横送り。CSS の touch-action でブラウザの拡大は止める）
    let pinch = 0; const gap = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    s.addEventListener('touchstart', e => { pinch = e.touches.length === 2 ? gap(e) : 0; }, { signal, passive: true });
    s.addEventListener('touchmove', e => { if (e.touches.length !== 2 || !pinch) return; e.preventDefault(); const g = gap(e); this.zoom(g / pinch, (e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2); pinch = g; }, { signal, passive: false });
    s.addEventListener('touchend', () => { pinch = 0; }, { signal, passive: true });
    // Esc は需要のグラフ→詳細→模式図の順に閉じる
    document.addEventListener('keydown', e => { if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return; if (this.demandKey) this.showDemand(null, true); else if (this.host.selected()) this.host.select(null); else this.host.close(); }, { signal });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelAnimationFrame(this.raf); this.raf = 0; } else this.loop(); }, { signal });
  }
}
