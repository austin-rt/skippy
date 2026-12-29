/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The flowchart page's script. build.ts strips its types and inlines it in template.html as a module that fetches
// data.json and passes it to start(), which fetches the packs the screenshots are cut from. Everything but load(), start() and its dagre adapter is pure, so the tests run it in Node.
import type { BuiltChart, BuiltNode, ChartEdge, PageData, View, Views } from './build.ts';

export interface ViewGraph { nodes: BuiltNode[]; edges: ChartEdge[] }
export interface Box { width: number; imgHeight: number; height: number }
export interface LayoutNode { id: string; width: number; height: number; parent?: string }
export interface LayoutEdge { from: string; to: string; label: string; width: number; height: number }
/** What dagre is given: each cluster as `c:<key>` with its label, the screens and the arrows. */
export interface LayoutInput { clusters: [string, string][]; nodes: LayoutNode[]; edges: LayoutEdge[] }
export interface Point { x: number; y: number }
export interface Placed { x: number; y: number; width: number; height: number }
export interface PlacedEdge { from: string; label: string; points: Point[]; x: number; y: number }
/** What dagre gives back: the canvas size and where each cluster, screen and arrow went. */
export interface Layout { width: number; height: number; clusters: Map<string, Placed>; nodes: Map<string, Placed>; edges: PlacedEdge[] }

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Only an https URL with no double quote, space, parenthesis or angle bracket, since a run's log is text from outside the page.
const CHECK_LINK = /\[([^\]\n]+)\]\((https:\/\/[^\s()<>"]+)\)/g;

/** A checked line as HTML: each markdown link to an https URL drawn as a link opening a new tab, everything else escaped. */
export function checkLineHtml(line: string): string {
  let html = '';
  let from = 0;
  for (const m of line.matchAll(CHECK_LINK)) {
    const [whole, text = '', url = ''] = m;
    html += `${esc(line.slice(from, m.index))}<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
    from = m.index + whole.length;
  }
  return html + esc(line.slice(from));
}

/** A frame of a pack as a WebP file of its own: a simple WebP's RIFF header, then the frame's VP8 chunk. */
export function frameFile(pack: Uint8Array, at: number, size: number): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(12 + size);
  const ascii = new TextEncoder();
  file.set(ascii.encode('RIFF'), 0);
  new DataView(file.buffer).setUint32(4, 4 + size, true);
  file.set(ascii.encode('WEBP'), 8);
  file.set(pack.subarray(at, at + size), 12);
  return file;
}

/** The view the page opens at: the one stored from the last visit, or the run's first view. */
export const pickView = (stored: string | null, views: Views): View => views.find(([v]) => v === stored)?.[0] ?? views[0][0];

export const viewButtons = (view: View, views: Views): string =>
  views.map(([v, label]) => `<button type="button" data-v="${esc(v)}" aria-pressed="${String(v === view)}">${esc(label)}</button>`).join('');

export const tocLinks = (charts: readonly BuiltChart[]): string => charts.map((c) => `<a href="#${c.id}">${esc(c.title)}</a>`).join('');

/** The screens a view shows and the arrows between them. A screen marked optional with no screenshot at the view is
 * left out, and each screen shown gets an arrow for each interaction that reaches a shown screen through left-out ones,
 * by the fewest of them. */
export function graphFor(chart: BuiltChart, view: View): ViewGraph {
  const present = new Set(chart.nodes.filter((nd) => nd.img[view] !== undefined || nd.optional !== true).map((nd) => nd.id));
  const leftOut = new Set(chart.nodes.filter((nd) => !present.has(nd.id)).map((nd) => nd.id));
  const outs = new Map<string, ChartEdge[]>();
  for (const e of chart.edges) outs.set(e.from, [...(outs.get(e.from) ?? []), e]);
  const edges = chart.edges.filter((x) => present.has(x.from) && present.has(x.to));
  for (const from of present) {
    // Breadth first, each left-out screen walked at one depth only, since left-out screens can lead to each other in a loop.
    const walked = new Set<string>();
    const firstReached = new Map<string, number>();
    let reached = (outs.get(from) ?? []).filter((x) => leftOut.has(x.to));
    for (let depth = 1; reached.length; depth += 1) {
      const fresh = reached.filter((i) => !walked.has(i.to));
      for (const i of fresh) walked.add(i.to);
      const next: ChartEdge[] = [];
      for (const i of fresh) {
        for (const o of outs.get(i.to) ?? []) {
          const label = i.label === o.label ? o.label : `${i.label}, then ${o.label.toLowerCase()}`;
          if (leftOut.has(o.to)) next.push({ from, to: o.to, label });
          else if (present.has(o.to) && (firstReached.get(o.to) ?? depth) === depth
            && !edges.some((x) => x.from === from && x.to === o.to && x.label === label)) {
            firstReached.set(o.to, depth);
            edges.push({ from, to: o.to, label });
          }
        }
      }
      reached = next;
    }
  }
  return { nodes: chart.nodes.filter((nd) => present.has(nd.id)), edges };
}

/** A screen's box at a view: phone screenshots are 390x844, and any other view's are 1280x800 or the run's ASPECT,
 * with 40px for the caption. */
export function nodeBox(view: View, aspect?: number): Box {
  const phone = view.startsWith('phone');
  const width = phone ? 200 : 380;
  const imgHeight = phone ? Math.round(width * 844 / 390) : Math.round(width * (aspect ?? 800 / 1280));
  return { width, imgHeight, height: imgHeight + 40 };
}

/** How many arrows leave each screen. */
export function outCounts(edges: readonly ChartEdge[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const e of edges) counts.set(e.from, (counts.get(e.from) ?? 0) + 1);
  return counts;
}

export function layoutInput(chart: BuiltChart, view: View, graph: ViewGraph, aspect?: number): LayoutInput {
  const box = nodeBox(view, aspect);
  return {
    clusters: Object.entries(chart.clusters).map(([key, label]) => [`c:${key}`, label]),
    nodes: graph.nodes.map((nd) => ({
      id: nd.id, width: box.width, height: box.height + (nd.note ? 16 : 0), ...(nd.c ? { parent: `c:${nd.c}` } : {}),
    })),
    edges: graph.edges.map((e) => ({ from: e.from, to: e.to, label: e.label, width: e.label.length * 6.6 + 20, height: 24 })),
  };
}

/** An arrow's path through dagre's points, curved at each bend. */
export const edgePath = (points: readonly Point[]): string => points.map((p, i) => {
  if (i === 0) return `M${String(p.x)},${String(p.y)}`;
  const q = points[i + 1];
  return q === undefined
    ? ` L${String(p.x)},${String(p.y)}`
    : ` Q${String(p.x)},${String(p.y)} ${String((p.x + q.x) / 2)},${String((p.y + q.y) / 2)}`;
}).join('');

function arrowMarker(id: string, color: string): string {
  return `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(${color})"/></marker>`;
}

/** One chart's canvas at a view, from where dagre placed everything. */
export function chartMarkup(chart: BuiltChart, view: View, graph: ViewGraph, layout: Layout, aspect?: number): string {
  const box = nodeBox(view, aspect);
  const counts = outCounts(graph.edges);
  const ways = (id: string): number => counts.get(id) ?? 0;
  const { width: gw, height: gh } = layout;
  let svg = `<svg width="${String(gw)}" height="${String(gh)}" viewBox="0 0 ${String(gw)} ${String(gh)}" aria-hidden="true"><defs>
    ${arrowMarker(`ah-${chart.id}`, '--arrow')}
    ${arrowMarker(`ahb-${chart.id}`, '--branch')}</defs>`;
  for (const [key, label] of Object.entries(chart.clusters)) {
    const c = layout.clusters.get(key);
    if (!c?.width) continue;
    svg += `<g class="cluster"><rect x="${String(c.x - c.width / 2 - 14)}" y="${String(c.y - c.height / 2 - 34)}" width="${String(c.width + 28)}" height="${String(c.height + 48)}" rx="14"/><text x="${String(c.x - c.width / 2)}" y="${String(c.y - c.height / 2 - 12)}">${esc(label)}</text></g>`;
  }
  let labels = '';
  for (const e of layout.edges) {
    const branch = ways(e.from) > 1 ? ' branch' : '';
    svg += `<g class="edge${branch}"><path d="${edgePath(e.points)}" marker-end="url(#${branch ? 'ahb' : 'ah'}-${chart.id})"/></g>`;
    labels += `<div class="elabel${branch}" style="left:${String(e.x)}px;top:${String(e.y)}px">${esc(e.label)}</div>`;
  }
  svg += '</svg>';
  let boxes = '';
  for (const nd of graph.nodes) {
    const p = layout.nodes.get(nd.id);
    if (p === undefined) continue;
    const frame = nd.img[view];
    const split = ways(nd.id) > 1 ? `<span class="split">${String(ways(nd.id))} ways on</span>` : '';
    const body = frame === undefined
      ? `<div class="miss" style="height:${String(box.imgHeight)}px">Not reached at this view</div>`
      : `<button type="button" class="full"><img data-f="${esc(frame)}" alt="${esc(nd.label)}, ${esc(view.replace('-', ' '))}" width="${String(box.width)}" height="${String(box.imgHeight)}"></button>`;
    const note = nd.note ? `<div class="note">${esc(nd.note)}</div>` : '';
    boxes += `<div class="node" style="left:${String(p.x - box.width / 2)}px;top:${String(p.y - p.height / 2)}px;width:${String(box.width)}px"><div class="cap"><span>${esc(nd.label)}</span>${split}</div>${note}${body}</div>`;
  }
  return `<div class="sizer"><div class="canvas" style="width:${String(gw)}px;height:${String(gh)}px">${svg}${labels}${boxes}</div></div>`;
}

/** A chart's section: its title, its canvas's stage and what the run checked in the flows it shows. */
export function sectionHtml(chart: BuiltChart, checks: PageData['checks']): string {
  const flows = [...new Set(chart.nodes.flatMap((nd) => (nd.flow ? [nd.flow] : [])))];
  const checked = flows.map((f) => {
    const lines = checks[f] ?? [];
    return lines.length ? `<h3>${esc(f)}</h3><ul>${lines.map((l) => `<li>${checkLineHtml(l)}</li>`).join('')}</ul>` : '';
  }).join('');
  return `<section class="chart" id="${chart.id}"><h2>${esc(chart.title)}</h2><p class="about">${esc(chart.about)}</p>
        <div class="stage" data-chart="${chart.id}" tabindex="0" aria-label="${esc(chart.title)} flowchart"></div>
        ${checked ? `<details class="checks"><summary>What the run checked</summary>${checked}</details>` : ''}</section>`;
}

export const zoomIn = (zoom: number | null): number => Math.min(1.5, (zoom ?? 0.5) + 0.1);
export const zoomOut = (zoom: number | null): number => Math.max(0.2, (zoom ?? 0.5) - 0.1);
/** The scale a chart is drawn at: the zoom picked, or, at Fit, the stage's width up to full size. */
export const scaleFor = (zoom: number | null, stageWidth: number, chartWidth: number): number => zoom ?? Math.min(1, (stageWidth - 2) / chartWidth);
export const zoomLabel = (zoom: number | null): string => (zoom === null ? 'Fit' : `${String(Math.round(zoom * 100))}%`);

// The browser side: dagre comes from cdnjs as a global, and the DOM is the page's.
interface DagreGraph {
  setGraph(options: object): void;
  setDefaultEdgeLabel(label: () => object): void;
  setNode(id: string, options: object): void;
  setParent(id: string, parent: string): void;
  setEdge(from: string, to: string, options: object, name: string): void;
  graph(): Placed;
  node(id: string): Placed;
  edges(): DagreEdgeRef[];
  edge(ref: DagreEdgeRef): DagreEdge;
}
interface DagreEdgeRef { v: string }
interface DagreEdge { label: string; points: Point[]; x: number; y: number }
interface GraphOptions { compound: boolean; multigraph: boolean }
interface DagreGraphlib { Graph: new (options: GraphOptions) => DagreGraph }
interface Dagre { graphlib: DagreGraphlib; layout(graph: DagreGraph): void }
declare const dagre: Dagre;

function layOut(input: LayoutInput): Layout {
  const g = new dagre.graphlib.Graph({ compound: true, multigraph: true });
  g.setGraph({ rankdir: 'TB', nodesep: 60, ranksep: 70, edgesep: 30, marginx: 30, marginy: 30 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const [id, label] of input.clusters) g.setNode(id, { label, clusterLabelPos: 'top', paddingTop: 30 });
  for (const nd of input.nodes) {
    g.setNode(nd.id, { width: nd.width, height: nd.height });
    if (nd.parent !== undefined) g.setParent(nd.id, nd.parent);
  }
  input.edges.forEach((e, i) => { g.setEdge(e.from, e.to, { label: e.label, width: e.width, height: e.height, labelpos: 'c' }, `e${String(i)}`); });
  dagre.layout(g);
  return {
    width: g.graph().width,
    height: g.graph().height,
    clusters: new Map(input.clusters.map(([id]) => [id.slice('c:'.length), g.node(id)])),
    nodes: new Map(input.nodes.map((nd) => [nd.id, g.node(nd.id)])),
    edges: g.edges().map((ref) => ({ from: ref.v, ...g.edge(ref) })),
  };
}

function find<K extends keyof HTMLElementTagNameMap>(root: ParentNode, selector: K): HTMLElementTagNameMap[K];
function find(root: ParentNode, selector: string): HTMLElement;
function find(root: ParentNode, selector: string): HTMLElement {
  const el = root.querySelector<HTMLElement>(selector);
  if (el === null) throw new Error(`the page has no ${selector}`);
  return el;
}

/** Fetches data.json and draws the page from it, or says in place of the charts why it could not. */
export async function load(get: (url: string) => Promise<Response>): Promise<void> {
  const fail = (why: string): void => {
    const charts = document.getElementById('charts');
    if (charts) charts.textContent = `The charts did not load: ${why}.`;
  };
  let answer: Response;
  try {
    answer = await get('data.json');
  } catch (error) {
    fail(`data.json could not be fetched (${String(error)}), as when the page is opened from disk`);
    return;
  }
  if (!answer.ok) {
    fail(`data.json answered ${String(answer.status)}`);
    return;
  }
  let data: unknown;
  try {
    data = await answer.json();
  } catch {
    fail('data.json is not JSON');
    return;
  }
  if (isPageData(data)) await start(data, get);
  else fail('data.json holds no charts, views and frames');
}

const isPageData = (value: unknown): value is PageData =>
  typeof value === 'object' && value !== null && 'charts' in value && Array.isArray(value.charts)
  && 'views' in value && Array.isArray(value.views) && value.views.length > 0 && 'checks' in value && typeof value.checks === 'object'
  && 'frames' in value && typeof value.frames === 'object' && value.frames !== null;

/** Draws the page from the charts and checks in data.json, fills each screen from its pack fetched with `get`, and wires
 * the view, zoom and full size controls. Resolves once the first view's screens are filled. */
export function start(data: PageData, get: (url: string) => Promise<Response>): Promise<void> {
  const read = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
  const write = (key: string, value: string): void => { try { localStorage.setItem(key, value); } catch { /* a private window keeps nothing */ } };
  let view = pickView(read('view'), data.views);
  let zoom: number | null = null;
  const packs = new Map<string, Promise<Uint8Array>>();
  const urls = new Map<string, Promise<string>>();

  const fetchPack = async (file: string): Promise<Uint8Array> => {
    const answer = await get(file);
    if (!answer.ok) throw new Error(`${file} answered ${String(answer.status)}`);
    return new Uint8Array(await answer.arrayBuffer());
  };
  const packOf = (file: string): Promise<Uint8Array> => {
    let pack = packs.get(file);
    if (pack === undefined) {
      pack = fetchPack(file);
      packs.set(file, pack);
    }
    return pack;
  };
  const cutFrame = async (key: string): Promise<string> => {
    const frame = data.frames[key];
    if (frame === undefined) throw new Error(`data.json has no frame ${key}`);
    const [file, at, size] = frame;
    return URL.createObjectURL(new Blob([frameFile(await packOf(file), at, size)], { type: 'image/webp' }));
  };
  const frameUrl = (key: string): Promise<string> => {
    let url = urls.get(key);
    if (url === undefined) {
      url = cutFrame(key);
      urls.set(key, url);
    }
    return url;
  };
  const showMiss = (button: HTMLElement, img: HTMLImageElement, reason: string): void => {
    const miss = document.createElement('div');
    miss.className = 'miss';
    // img.height is the drawn height, which a broken image no longer has; chartHtml writes the box height as the attribute.
    miss.style.height = `${String(img.getAttribute('height'))}px`;
    miss.textContent = `The screenshot did not load: ${reason}`;
    button.replaceWith(miss);
  };
  const fill = async (): Promise<void> => {
    await Promise.all([...document.querySelectorAll<HTMLElement>('button.full')].map(async (button) => {
      const img = find(button, 'img');
      const key = String(img.dataset['f']);
      try {
        const url = await frameUrl(key);
        img.addEventListener('error', () => { showMiss(button, img, `${key} did not decode`); }, { once: true });
        img.setAttribute('src', url);
        button.addEventListener('click', () => { openFull(button, img); });
      } catch (error) {
        showMiss(button, img, error instanceof Error ? error.message : String(error));
      }
    }));
  };

  const applyZoom = (): void => {
    for (const stage of document.querySelectorAll<HTMLElement>('.stage')) {
      const w = Number(stage.dataset['w']);
      const h = Number(stage.dataset['h']);
      const z = scaleFor(zoom, stage.clientWidth, w);
      find(stage, '.canvas').style.transform = `scale(${String(z)})`;
      const sizer = find(stage, '.sizer');
      sizer.style.width = `${String(w * z)}px`;
      sizer.style.height = `${String(h * z)}px`;
    }
    find(document, '#zval').textContent = zoomLabel(zoom);
  };
  const renderAll = (): Promise<void> => {
    const charts = find(document, '#charts');
    if (!charts.children.length) charts.innerHTML = data.charts.map((c) => sectionHtml(c, data.checks)).join('');
    for (const chart of data.charts) {
      const stage = find(document, `.stage[data-chart="${chart.id}"]`);
      const graph = graphFor(chart, view);
      const layout = layOut(layoutInput(chart, view, graph, data.aspect));
      stage.innerHTML = chartMarkup(chart, view, graph, layout, data.aspect);
      stage.dataset['w'] = String(layout.width);
      stage.dataset['h'] = String(layout.height);
    }
    applyZoom();
    return fill();
  };

  const views = find(document, '#views');
  views.innerHTML = viewButtons(view, data.views);
  views.addEventListener('click', (ev) => {
    const button = ev.target instanceof Element ? ev.target.closest<HTMLElement>('button') : null;
    const picked = data.views.find(([v]) => v === button?.dataset['v']);
    if (picked === undefined) return;
    [view] = picked;
    write('view', view);
    views.querySelectorAll<HTMLElement>('button').forEach((b) => { b.setAttribute('aria-pressed', String(b.dataset['v'] === view)); });
    void renderAll();
  });
  find(document, '#toc').innerHTML = tocLinks(data.charts);
  find(document, '#zin').addEventListener('click', () => { zoom = zoomIn(zoom); applyZoom(); });
  find(document, '#zout').addEventListener('click', () => { zoom = zoomOut(zoom); applyZoom(); });
  find(document, '#zfit').addEventListener('click', () => { zoom = null; applyZoom(); });
  addEventListener('resize', () => { if (zoom === null) applyZoom(); });

  // A blob URL cannot open in a new tab from the artifact's sandbox, so a screen opens full size over the page.
  const full = find(document, '#full');
  const fullImg = find(full, 'img');
  let opener: HTMLElement | null = null;
  const closeFull = (): void => {
    full.hidden = true;
    opener?.focus();
    opener = null;
  };
  const openFull = (button: HTMLElement, img: HTMLImageElement): void => {
    fullImg.src = img.src;
    fullImg.alt = img.alt;
    full.hidden = false;
    opener = button;
    full.focus();
  };
  full.addEventListener('click', closeFull);
  addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || full.hidden) return;
    // claude.ai takes focus out of the artifact's frame at an Escape the page leaves unhandled.
    ev.preventDefault();
    closeFull();
  });
  return renderAll();
}
