// Builds a UX flowchart page from a run's screenshots: each screen a node, each interaction a labeled arrow,
// branches as separate arrows, laid out in the browser with dagre for whichever view is picked.
//
//   RUN=<run folder> CHARTS=<charts.ts> TITLE='<page name>' INTRO='<one paragraph>' [VIEWS='id:Label,...'] [ASPECT=<h/w>] node build.ts <out folder>
//
// RUN holds one folder per view of screenshots named <flow>--<NN>-<step>.png, and optionally phone-light/log*.txt
// with a "== <flow>" line before each flow's checks. VIEWS names the views, phone and desktop light and dark when
// unset. ASPECT is the screenshots' height over width at every view whose id does not start with "phone".
// CHARTS is a module exporting CHARTS: Chart[] (types below), [{ id, title, about, clusters: { key: 'Label' }, nodes, edges }], where
//   node = { id, refs: 'flow/step' or ['flow/step', ...] (the first present at a view is used), label,
//            c: cluster key, note: a line under the label, optional: true for a screen some views don't have }
//   edge = { from, to, label: the interaction in the user's words }
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { esc } from './page.ts';

export type View = string;
/** A view's id, which names its screenshot folder, and the label its button shows. */
export type ViewEntry = [View, string];
/** The run's views, in the order the page shows them, the first being the one it opens at. */
export type Views = [ViewEntry, ...ViewEntry[]];
export interface ChartNode { id: string; refs: string | readonly string[]; label: string; c?: string; note?: string; optional?: boolean }
export interface ChartEdge { from: string; to: string; label: string }
export interface Chart { id: string; title: string; about: string; clusters: Record<string, string>; nodes: ChartNode[]; edges: ChartEdge[] }
export interface BuiltNode extends Omit<ChartNode, 'refs'> { img: Partial<Record<View, string>>; flow?: string }
export interface BuiltChart extends Omit<Chart, 'nodes'> { nodes: BuiltNode[] }
/** Each view's screenshots, from `flow/step` to the file name. */
export type Shots = Readonly<Record<View, ReadonlyMap<string, string>>>;
/** The built charts, and each image they show with the screenshot it is made from, in the order first shown. */
export interface Plan { charts: BuiltChart[]; images: Map<string, string> }
export interface PageData { charts: BuiltChart[]; checks: Record<string, string[]>; views: Views; aspect?: number }
interface ChartsModule { CHARTS: Chart[] }

const SHOT = /^(.+)--\d+-(.+)\.png$/;
const MARK = /^== (.+)$/;
export const DEFAULT_VIEWS = 'phone-light:Phone light,phone-dark:Phone dark,desktop-light:Desktop light,desktop-dark:Desktop dark';
/** The folder the run's log is read from, whichever views the run has. */
const LOG_VIEW = 'phone-light';

function viewEntry(entry: string): ViewEntry {
  const colon = entry.indexOf(':');
  const [id, label] = colon === -1 ? [entry, entry] : [entry.slice(0, colon), entry.slice(colon + 1)];
  if (!id || !label) throw new Error(`VIEWS entry "${entry}" needs an id and a label, as id:Label`);
  return [id, label];
}

/** VIEWS as comma-separated `id:Label` pairs, an id alone being its own label. */
export function parseViews(spec = DEFAULT_VIEWS): Views {
  const [first = '', ...rest] = spec.split(',');
  const views: Views = [viewEntry(first), ...rest.map(viewEntry)];
  const seen = new Set<string>();
  for (const [id] of views) {
    if (seen.has(id)) throw new Error(`VIEWS names "${id}" twice`);
    seen.add(id);
  }
  return views;
}

/** ASPECT as a number, or undefined when it is not set. */
export function parseAspect(spec: string | undefined): number | undefined {
  if (spec === undefined) return undefined;
  const aspect = Number(spec);
  if (!Number.isFinite(aspect) || aspect <= 0) throw new Error(`ASPECT must be a positive number, got "${spec}"`);
  return aspect;
}

/** The `flow/step` a screenshot named `<flow>--<NN>-<step>.png` shows, or null for any other file. */
export const shotRef = (file: string): string | null => (SHOT.test(file) ? file.replace(SHOT, '$1/$2') : null);

export function indexShots(files: readonly string[]): Map<string, string> {
  const shots = new Map<string, string>();
  for (const file of files) {
    const ref = shotRef(file);
    if (ref !== null) shots.set(ref, file);
  }
  return shots;
}

/** The first of a node's refs that has a screenshot, with its file name. */
export function pickShot(refs: string | readonly string[], shots: ReadonlyMap<string, string>): [string, string] | null {
  for (const ref of [refs].flat()) {
    const file = shots.get(ref);
    if (file !== undefined) return [ref, file];
  }
  return null;
}

export function planCharts(charts: readonly Chart[], run: string, shots: Shots): Plan {
  const images = new Map<string, string>();
  const built = charts.map((chart) => ({
    ...chart,
    nodes: chart.nodes.map(({ refs, ...rest }) => {
      const node: BuiltNode = { ...rest, img: {} };
      for (const [view, viewShots] of Object.entries(shots)) {
        const shot = pickShot(refs, viewShots);
        if (shot === null) continue;
        const [ref, file] = shot;
        const img = `img/${ref.replace('/', '--')}--${view}.webp`;
        images.set(img, `${run}/${view}/${file}`);
        node.img[view] = img;
        node.flow = ref.slice(0, ref.indexOf('/'));
      }
      return node;
    }),
  }));
  return { charts: built, images };
}

/** What the run checked, by flow: each log's lines after a `== <flow>` line, with the time prefix taken off. */
export function parseChecks(logs: readonly string[]): Record<string, string[]> {
  const checks: Record<string, string[]> = {};
  for (const log of logs) {
    let flow = '';
    for (const raw of log.split('\n')) {
      const line = raw.replace(/^[0-9.]+s /, '');
      if (MARK.test(line)) {
        flow = line.slice('== '.length);
        continue;
      }
      if (flow && line.trim()) (checks[flow] ??= []).push(line);
    }
  }
  return checks;
}

/** Each screen with no screenshot at a view, as `<chart>/<node>@<view>`, leaving out screens marked optional. */
export const missingScreens = (charts: readonly BuiltChart[], views: Views): string[] =>
  charts.flatMap((c) => c.nodes.flatMap((nd) => views.filter(([v]) => !nd.img[v] && !nd.optional).map(([v]) => `${c.id}/${nd.id}@${v}`)));

/** page.ts as the JavaScript the page runs. */
export const pageScript = (): string => stripTypeScriptTypes(readFileSync(new URL('page.ts', import.meta.url), 'utf8'));

// Replacer functions, since a replacement string expands `$&` and its kin.
export const fillPage = (template: string, title: string, intro: string, script: string): string => template
  .replaceAll('__TITLE__', () => esc(title))
  .replace('__INTRO__', () => esc(intro))
  .replace('/*__PAGE__*/', () => script);

/** The files to send at the next publish: those listed already, then those just written, each once. */
export const addChanged = (listed: readonly string[], written: readonly string[]): string[] => [...new Set([...listed, ...written])];

const isPathList = (value: unknown): value is string[] => Array.isArray(value) && value.every((p) => typeof p === 'string');

function readChanged(file: string): string[] {
  if (!existsSync(file)) return [];
  const listed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!isPathList(listed)) throw new Error(`${file} must be a list of file paths`);
  return listed;
}

/** Writes `text` to `file` unless the file holds it already, and says whether it wrote. */
function writeIfChanged(file: string, text: string): boolean {
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  writeFileSync(file, text);
  return true;
}

const isChartsModule = (mod: unknown): mod is ChartsModule =>
  typeof mod === 'object' && mod !== null && 'CHARTS' in mod && Array.isArray(mod.CHARTS);

function readShots(run: string, views: Views): Shots {
  const at = (view: View): Map<string, string> => indexShots(existsSync(`${run}/${view}`) ? readdirSync(`${run}/${view}`) : []);
  return Object.fromEntries(views.map(([view]) => [view, at(view)]));
}

/** The run's log files among a folder's file names, in name order, so their checks keep the order the run wrote them. */
export const logFiles = (names: readonly string[]): string[] => names.filter((f) => /^log.*\.txt$/.test(f)).sort();

function readLogs(run: string): string[] {
  const dir = `${run}/${LOG_VIEW}`;
  if (!existsSync(dir)) return [];
  return logFiles(readdirSync(dir)).map((f) => readFileSync(`${dir}/${f}`, 'utf8'));
}

/** Writes `<out>/index.html`, `<out>/data.json` and the images, adds each file it changed to `<out>/changed.json`, and
 * says how many images and which screens are missing. */
export async function build(env: NodeJS.ProcessEnv, outArg: string | undefined): Promise<string> {
  const { RUN: run, CHARTS: chartsPath, TITLE: title = 'Flowchart', INTRO: intro = '' } = env;
  const out = resolve(outArg ?? '.');
  if (!run || !chartsPath) throw new Error('RUN and CHARTS are required');
  const views = parseViews(env['VIEWS']);
  const aspect = parseAspect(env['ASPECT']);
  const mod: unknown = await import(pathToFileURL(resolve(chartsPath)).href);
  if (!isChartsModule(mod)) throw new Error(`${chartsPath} must export CHARTS, a Chart[]`);
  const { charts, images } = planCharts(mod.CHARTS, run, readShots(run, views));
  mkdirSync(`${out}/img`, { recursive: true });
  const changedFile = `${out}/changed.json`;
  const listed = readChanged(changedFile);
  const logs = readLogs(run);
  const written: string[] = [];
  // Written even when a build stops partway, since a file made now is newer than its source and the next build skips it.
  try {
    for (const [img, source] of images) {
      const dest = `${out}/${img}`;
      if (existsSync(dest) && statSync(source).mtimeMs <= statSync(dest).mtimeMs) continue;
      execFileSync('magick', [source, '-resize', '50%', '-quality', '80', dest]);
      written.push(img);
    }
    const template = readFileSync(new URL('template.html', import.meta.url), 'utf8');
    const data: PageData = { charts, checks: parseChecks(logs), views, ...(aspect === undefined ? {} : { aspect }) };
    if (writeIfChanged(`${out}/index.html`, fillPage(template, title, intro, pageScript()))) written.push('index.html');
    if (writeIfChanged(`${out}/data.json`, JSON.stringify(data))) written.push('data.json');
  } finally {
    writeFileSync(changedFile, JSON.stringify(addChanged(listed, written)));
  }
  const missing = missingScreens(charts, views);
  const summary = `${String(images.size)} images; missing: ${missing.length ? missing.join(', ') : 'none'}`;
  return logs.length || views.some(([v]) => v === LOG_VIEW) ? summary : `${summary}\nno checks read: the run's log goes in ${run}/${LOG_VIEW}, whichever views VIEWS names`;
}

if (import.meta.main) console.log(await build(process.env, process.argv[2]));
