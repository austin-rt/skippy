// Builds a UX flowchart page from a run's screenshots: each screen a node, each interaction a labeled arrow,
// branches as separate arrows, laid out in the browser with dagre for whichever view is picked. Each screenshot becomes a
// half-size WebP in <out>/cache, and each view's are packed in order into animated WebPs, img/<view>-<n>.webp, which the
// page cuts each screen back out of, so a chart of any size stays well within the 512 files an artifact holds.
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
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
/** A node with, at each view that has its screenshot, the key of its frame. */
export interface BuiltNode extends Omit<ChartNode, 'refs'> { img: Partial<Record<View, string>>; flow?: string }
export interface BuiltChart extends Omit<Chart, 'nodes'> { nodes: BuiltNode[] }
/** Each view's screenshots, from `flow/step` to the file name. */
export type Shots = Readonly<Record<View, ReadonlyMap<string, string>>>;
/** The built charts, and each frame they show by its key with the screenshot it is made from, in the order first shown. */
export interface Plan { charts: BuiltChart[]; images: Map<string, string> }
/** Where a frame's VP8 chunk sits: the pack it is in, its offset there and its length. */
export type Frame = [file: string, at: number, size: number];
export interface PageData { charts: BuiltChart[]; checks: Record<string, string[]>; views: Views; frames: Record<string, Frame>; aspect?: number }
/** A simple lossy WebP's VP8 chunk, its header and pad byte included, and the picture's size. */
export interface Picture { chunk: Buffer; width: number; height: number }
/** One pack's bytes, and where each of its frames sits. */
interface Packed { pack: Buffer; frames: Record<string, Frame> }
/** A view's packs by file name, and where each of its frames sits. */
export interface Packs { packs: Map<string, Buffer>; frames: Record<string, Frame> }
interface ChartsModule { CHARTS: Chart[] }

const SHOT = /^(.+)--\d+-(.+)\.png$/;
const MARK = /^== (.+)$/;
export const DEFAULT_VIEWS = 'phone-light:Phone light,phone-dark:Phone dark,desktop-light:Desktop light,desktop-dark:Desktop dark';
/** The folder the run's log is read from, whichever views the run has. */
const LOG_VIEW = 'phone-light';
/** The most bytes a pack holds, unless one picture alone is larger: small, so a view's screens fill in as each pack lands. */
export const PACK_BYTES = 2 * 1024 * 1024;
// RIFF and WEBP, then a VP8X and an ANIM chunk, before the frames, and each frame's ANMF header before its VP8 chunk.
const PACK_HEAD = 12 + 18 + 14;
const FRAME_HEAD = 24;
const FRAME_MS = 1000;
const ANIMATED = 0x02;
const NO_BLEND = 0x02;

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
        const key = `${ref.replace('/', '--')}--${view}`;
        images.set(key, `${run}/${view}/${file}`);
        node.img[view] = key;
        node.flow = ref.slice(0, ref.indexOf('/'));
      }
      return node;
    }),
  }));
  return { charts: built, images };
}

/** The picture in a simple lossy WebP, as magick makes with -strip -alpha off; `name` names the file in the error. */
export function readPicture(webp: Buffer, name: string): Picture {
  const size = webp.length >= 30 ? webp.readUInt32LE(16) : 0;
  const end = 20 + size + (size % 2);
  const simple = webp.toString('latin1', 0, 4) === 'RIFF' && webp.toString('latin1', 8, 16) === 'WEBPVP8 '
    && webp.readUIntBE(23, 3) === 0x9d012a && end <= webp.length;
  if (!simple) throw new Error(`${name} is not a simple lossy WebP, as magick makes with -strip -alpha off`);
  return { chunk: webp.subarray(12, end), width: webp.readUInt16LE(26) & 0x3fff, height: webp.readUInt16LE(28) & 0x3fff };
}

const u24 = (n: number): Buffer => {
  const b = Buffer.alloc(3);
  b.writeUIntLE(n, 0, 3);
  return b;
};

function riffChunk(id: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

/** One pack: an animated WebP of the pictures, one frame each, named `file`, and where each frame's VP8 chunk sits in it. */
function packFile(file: string, pictures: readonly [string, Picture][]): Packed {
  const width = Math.max(...pictures.map(([, p]) => p.width));
  const height = Math.max(...pictures.map(([, p]) => p.height));
  const parts = [
    riffChunk('VP8X', Buffer.concat([Buffer.from([ANIMATED, 0, 0, 0]), u24(width - 1), u24(height - 1)])),
    riffChunk('ANIM', Buffer.alloc(6)),
  ];
  const frames: Record<string, Frame> = {};
  let at = PACK_HEAD;
  for (const [key, p] of pictures) {
    const head = Buffer.concat([u24(0), u24(0), u24(p.width - 1), u24(p.height - 1), u24(FRAME_MS), Buffer.from([NO_BLEND])]);
    parts.push(riffChunk('ANMF', Buffer.concat([head, p.chunk])));
    frames[key] = [file, at + FRAME_HEAD, p.chunk.length];
    at += FRAME_HEAD + p.chunk.length;
  }
  return { pack: riffChunk('RIFF', Buffer.concat([Buffer.from('WEBP', 'latin1'), ...parts])), frames };
}

/** A view's pictures, in order, as packs of at most `limit` bytes named `img/<view>-<n>.webp`, and where each frame is. */
export function packPictures(view: View, pictures: ReadonlyMap<string, Picture>, limit = PACK_BYTES): Packs {
  const batches: [string, Picture][][] = [];
  let bytes = 0;
  for (const entry of pictures) {
    const size = FRAME_HEAD + entry[1].chunk.length;
    const last = batches.at(-1);
    if (last === undefined || bytes + size > limit) {
      batches.push([entry]);
      bytes = PACK_HEAD + size;
    } else {
      last.push(entry);
      bytes += size;
    }
  }
  const packs = new Map<string, Buffer>();
  const frames: Record<string, Frame> = {};
  batches.forEach((batch, i) => {
    const file = `img/${view}-${String(i + 1)}.webp`;
    const made = packFile(file, batch);
    packs.set(file, made.pack);
    Object.assign(frames, made.frames);
  });
  return { packs, frames };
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

/** Writes `data` to `file` unless the file holds it already, and says whether it wrote. */
function writeIfChanged(file: string, data: string | Buffer): boolean {
  if (existsSync(file) && readFileSync(file).equals(Buffer.from(data))) return false;
  writeFileSync(file, data);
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

/** Writes `<out>/index.html`, `<out>/data.json` and each view's packs, removes the files in `<out>/img` the page no
 * longer uses, adds each file it changed to `<out>/changed.json`, and says how many images and which screens are missing. */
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
  mkdirSync(`${out}/cache`, { recursive: true });
  const changedFile = `${out}/changed.json`;
  const listed = readChanged(changedFile);
  const logs = readLogs(run);
  const written: string[] = [];
  const cached = (key: string): string => `cache/${key}.webp`;
  // Written even when a build stops partway, since a pack written now matches its pictures and the next build skips it.
  try {
    for (const [key, source] of images) {
      const dest = `${out}/${cached(key)}`;
      if (existsSync(dest) && statSync(source).mtimeMs <= statSync(dest).mtimeMs) continue;
      execFileSync('magick', [source, '-resize', '50%', '-quality', '80', '-strip', '-alpha', 'off', dest]);
    }
    const pictureOf = (key: string): Picture => {
      const file = `${out}/${cached(key)}`;
      try {
        return readPicture(readFileSync(file), cached(key));
      } catch (error) {
        // Left in place, it is newer than its screenshot, so every later build would skip remaking it and stop again.
        rmSync(file, { force: true });
        throw error;
      }
    };
    const frames: Record<string, Frame> = {};
    const used = new Set<string>();
    for (const [view] of views) {
      const keys = new Set(charts.flatMap((c) => c.nodes.flatMap((nd) => nd.img[view] ?? [])));
      const pictures = new Map([...keys].map((key) => [key, pictureOf(key)]));
      const made = packPictures(view, pictures);
      for (const [file, pack] of made.packs) {
        used.add(file);
        if (writeIfChanged(`${out}/${file}`, pack)) written.push(file);
      }
      Object.assign(frames, made.frames);
    }
    for (const name of readdirSync(`${out}/img`)) if (!used.has(`img/${name}`)) rmSync(`${out}/img/${name}`);
    const template = readFileSync(new URL('template.html', import.meta.url), 'utf8');
    const data: PageData = { charts, checks: parseChecks(logs), views, frames, ...(aspect === undefined ? {} : { aspect }) };
    if (writeIfChanged(`${out}/index.html`, fillPage(template, title, intro, pageScript()))) written.push('index.html');
    if (writeIfChanged(`${out}/data.json`, JSON.stringify(data))) written.push('data.json');
  } finally {
    // A file an earlier build listed and this one removed is no longer there to send.
    writeFileSync(changedFile, JSON.stringify(addChanged(listed, written).filter((file) => existsSync(`${out}/${file}`))));
  }
  const missing = missingScreens(charts, views);
  const summary = `${String(images.size)} images; missing: ${missing.length ? missing.join(', ') : 'none'}`;
  return logs.length || views.some(([v]) => v === LOG_VIEW) ? summary : `${summary}\nno checks read: the run's log goes in ${run}/${LOG_VIEW}, whichever views VIEWS names`;
}

if (import.meta.main) console.log(await build(process.env, process.argv[2]));
