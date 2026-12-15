import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  addChanged, build, fillPage, indexShots, logFiles, missingScreens, packPictures, pageScript, parseAspect, parseChecks, parseViews, pickShot, planCharts,
  readPicture, shotRef, type BuiltChart, type Chart, type Picture, type Shots, type Views,
} from '../skills/ux-flowchart/build.ts';
import { esc, frameFile } from '../skills/ux-flowchart/page.ts';

const BUILD = fileURLToPath(new URL('../skills/ux-flowchart/build.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-ux-flowchart-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

// Two simple lossy WebPs as magick makes them, 4x4 and 2x6.
const WEBP_4X4 = Buffer.from('UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoEAAQAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=', 'base64');
const WEBP_2X6 = Buffer.from('UklGRjoAAABXRUJQVlA4IC4AAACQAQCdASoCAAYAAUAmJaACdLoAA5gA/vtV4/+lwf/S4P/pcH/pcH8bss4bpAAA', 'base64');

// magick stands in as a script that logs its arguments and copies the WebP MAGICK_FRAME names to the output file it is given last.
const bin = path.join(base, 'bin');
const magickLog = path.join(base, 'magick.log');
const frame4x4 = path.join(base, '4x4.webp');
const frame2x6 = path.join(base, '2x6.webp');
fs.mkdirSync(bin);
fs.writeFileSync(frame4x4, WEBP_4X4);
fs.writeFileSync(frame2x6, WEBP_2X6);
// It fails, making nothing, on an output path that holds MAGICK_FAIL, and writes a file that is not a WebP on one that
// holds MAGICK_JUNK, when those are set.
fs.writeFileSync(path.join(bin, 'magick'), '#!/bin/sh\necho "$@" >> "$MAGICK_LOG"\nfor last; do :; done\n'
  + 'if [ -n "$MAGICK_FAIL" ]; then case "$last" in *"$MAGICK_FAIL"*) exit 1;; esac; fi\n'
  + 'if [ -n "$MAGICK_JUNK" ]; then case "$last" in *"$MAGICK_JUNK"*) echo junk > "$last"; exit 0;; esac; fi\n'
  + 'cp "$MAGICK_FRAME" "$last"\n', { mode: 0o755 });
process.env['PATH'] = `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`;
process.env['MAGICK_LOG'] = magickLog;
process.env['MAGICK_FRAME'] = frame4x4;
/** Runs `body` with one of the stand-in's variables set, and puts it back after: MAGICK_FRAME to the 4x4 picture, the others
 * to empty, which the stand-in reads as unset. */
async function withEnv(name: string, value: string, body: () => Promise<unknown>): Promise<void> {
  process.env[name] = value;
  try {
    await body();
  } finally {
    process.env[name] = name === 'MAGICK_FRAME' ? frame4x4 : '';
  }
}
const magickCalls = (): string[] => (fs.existsSync(magickLog) ? fs.readFileSync(magickLog, 'utf8').trim().split('\n') : []);

const EMPTY = new Map<string, string>();
const noShots: Shots = { 'phone-light': EMPTY, 'phone-dark': EMPTY, 'desktop-light': EMPTY, 'desktop-dark': EMPTY };
const chart = (nodes: Chart['nodes']): Chart => ({ id: 'main', title: 'Main', about: 'About', clusters: {}, nodes, edges: [] });
const FOUR_VIEWS: Views = [['phone-light', 'Phone light'], ['phone-dark', 'Phone dark'], ['desktop-light', 'Desktop light'], ['desktop-dark', 'Desktop dark']];
const IOS_VIEWS: Views = [['ios-light', 'iOS light'], ['ios-dark', 'iOS dark']];

let runs = 0;
interface RunFiles { run: string; charts: string }
/** A made-up run folder with one empty PNG per given `<view>/<file>`, a charts module and the given logs. */
function makeRun(shots: string[], charts: string, logs: Record<string, string> = {}): RunFiles {
  runs += 1;
  const run = path.join(base, `run-${String(runs)}`);
  for (const shot of shots) {
    fs.mkdirSync(path.join(run, path.dirname(shot)), { recursive: true });
    fs.writeFileSync(path.join(run, shot), '');
  }
  for (const [name, text] of Object.entries(logs)) {
    fs.mkdirSync(path.join(run, 'phone-light'), { recursive: true });
    fs.writeFileSync(path.join(run, 'phone-light', name), text);
  }
  const chartsFile = path.join(base, `charts-${String(runs)}.ts`);
  fs.writeFileSync(chartsFile, charts);
  return { run, charts: chartsFile };
}
const ONE_CHART = "export const CHARTS = [{ id: 'main', title: 'Main', about: 'About', clusters: {}, edges: [], "
  + "nodes: [{ id: 'open', refs: 'start/open', label: 'Open' }] }];\n";

void describe('esc', () => {
  void it('escapes the four characters that break HTML text and attributes', () => {
    assert.equal(esc('a & <b> "c"'), 'a &amp; &lt;b&gt; &quot;c&quot;');
  });
});

void describe('parseViews', () => {
  void it('is the four phone and desktop views when VIEWS is unset', () => {
    assert.deepEqual(parseViews(undefined), FOUR_VIEWS);
  });

  void it('reads each id:Label pair in order', () => {
    assert.deepEqual(parseViews('ios-light:iOS light,ios-dark:iOS dark'), IOS_VIEWS);
  });

  void it('takes an id alone as its own label', () => {
    assert.deepEqual(parseViews('terminal'), [['terminal', 'terminal']]);
  });

  void it('keeps a colon inside a label', () => {
    assert.deepEqual(parseViews('terminal:Terminal: dark'), [['terminal', 'Terminal: dark']]);
  });

  void it('refuses an entry with no id, naming it', () => {
    assert.throws(() => parseViews('ios-light:iOS light,:iOS dark'), /^Error: VIEWS entry ":iOS dark" needs an id and a label, as id:Label$/);
  });

  void it('refuses an entry with no label, naming it', () => {
    assert.throws(() => parseViews('ios-light:'), /^Error: VIEWS entry "ios-light:" needs an id and a label/);
  });

  void it('refuses an empty entry', () => {
    assert.throws(() => parseViews('ios-light,'), /^Error: VIEWS entry "" needs an id and a label/);
  });

  void it('refuses an id named twice', () => {
    assert.throws(() => parseViews('ios-light:iOS light,ios-light:Light'), /^Error: VIEWS names "ios-light" twice$/);
  });
});

void describe('parseAspect', () => {
  void it('is unset when ASPECT is unset', () => {
    assert.equal(parseAspect(undefined), undefined);
  });

  void it('reads a height over width', () => {
    assert.equal(parseAspect('2.1641'), 2.1641);
  });

  void it('refuses a value that is not a number', () => {
    assert.throws(() => parseAspect('tall'), /^Error: ASPECT must be a positive number, got "tall"$/);
  });

  void it('refuses zero', () => {
    assert.throws(() => parseAspect('0'), /^Error: ASPECT must be a positive number, got "0"$/);
  });
});

void describe('shotRef', () => {
  void it('reads flow and step from <flow>--<NN>-<step>.png', () => {
    assert.equal(shotRef('code-wrong--03-wrong-code.png'), 'code-wrong/wrong-code');
  });

  void it('gives null for a file that is not a screenshot', () => {
    assert.equal(shotRef('log.txt'), null);
  });
});

void describe('indexShots', () => {
  void it('maps each screenshot to its file and leaves other files out', () => {
    assert.deepEqual([...indexShots(['start--01-open.png', 'log.txt'])], [['start/open', 'start--01-open.png']]);
  });
});

void describe('pickShot', () => {
  void it('skips a ref with no screenshot', () => {
    const shots = new Map([['b/two', 'b--02-two.png']]);
    assert.deepEqual(pickShot(['a/one', 'b/two'], shots), ['b/two', 'b--02-two.png']);
  });

  void it('takes the first ref when more than one has a screenshot', () => {
    const shots = new Map([['b/two', 'b--02-two.png'], ['a/one', 'a--01-one.png']]);
    assert.deepEqual(pickShot(['a/one', 'b/two'], shots), ['a/one', 'a--01-one.png']);
  });

  void it('gives null when no ref has a screenshot', () => {
    assert.equal(pickShot('a/one', EMPTY), null);
  });

  void it('does not count a ref named like an Object key as present', () => {
    assert.equal(pickShot('constructor', EMPTY), null);
  });
});

void describe('planCharts', () => {
  const shots: Shots = { ...noShots, 'phone-light': new Map([['start/open', 'start--01-open.png']]) };

  void it('gives a node the frame of each view that has its screenshot, and no other', () => {
    const { charts } = planCharts([chart([{ id: 'open', refs: 'start/open', label: 'Open' }])], 'run', shots);
    assert.deepEqual(charts[0]?.nodes[0]?.img, { 'phone-light': 'start--open--phone-light' });
  });

  void it("sets a node's flow from its screenshot's ref", () => {
    const { charts } = planCharts([chart([{ id: 'open', refs: 'start/open', label: 'Open' }])], 'run', shots);
    assert.equal(charts[0]?.nodes[0]?.flow, 'start');
  });

  void it('names the frame after the ref that has a screenshot, not the first ref', () => {
    const { charts } = planCharts([chart([{ id: 'open', refs: ['start/gone', 'start/open'], label: 'Open' }])], 'run', shots);
    assert.deepEqual(charts[0]?.nodes[0]?.img, { 'phone-light': 'start--open--phone-light' });
  });

  void it('sets flow from the ref that has a screenshot, not the first ref', () => {
    const { charts } = planCharts([chart([{ id: 'open', refs: ['code/gone', 'start/open'], label: 'Open' }])], 'run', shots);
    assert.equal(charts[0]?.nodes[0]?.flow, 'start');
  });

  void it('leaves flow off a node with no screenshot', () => {
    const { charts } = planCharts([chart([{ id: 'gone', refs: 'start/gone', label: 'Gone' }])], 'run', shots);
    assert.equal('flow' in (charts[0]?.nodes[0] ?? {}), false);
  });

  void it('names frames after the views the run has', () => {
    const iosShots: Shots = { 'ios-light': EMPTY, 'ios-dark': new Map([['start/open', 'start--01-open.png']]) };
    const { images } = planCharts([chart([{ id: 'open', refs: 'start/open', label: 'Open' }])], 'run', iosShots);
    assert.deepEqual([...images], [['start--open--ios-dark', 'run/ios-dark/start--01-open.png']]);
  });

  void it('lists a frame two nodes share once, with the screenshot it comes from', () => {
    const nodes = [{ id: 'a', refs: 'start/open', label: 'A' }, { id: 'b', refs: 'start/open', label: 'B' }];
    const { images } = planCharts([chart(nodes)], 'run', shots);
    assert.deepEqual([...images], [['start--open--phone-light', 'run/phone-light/start--01-open.png']]);
  });
});

void describe('parseChecks', () => {
  void it("files each line under the flow named above it, with the time prefix taken off", () => {
    assert.deepEqual(parseChecks(['== start\n1.25s saw the form\nsent it']), { start: ['saw the form', 'sent it'] });
  });

  void it('keeps a time inside a check line that has no time prefix', () => {
    assert.deepEqual(parseChecks(['== start\nwaited 2s for the code']), { start: ['waited 2s for the code'] });
  });

  void it('reads an == inside a check line as part of the check, not as a new flow', () => {
    assert.deepEqual(parseChecks(['== start\nstatus == 200']), { start: ['status == 200'] });
  });

  void it('reads a mark that carries a time prefix', () => {
    assert.deepEqual(parseChecks(['0.10s == start\n1.25s saw it']), { start: ['saw it'] });
  });

  void it('switches flow at each mark in a log', () => {
    assert.deepEqual(parseChecks(['== start\none\n== code\ntwo']), { start: ['one'], code: ['two'] });
  });

  void it('drops lines before the first flow mark and blank lines', () => {
    assert.deepEqual(parseChecks(['before\n== start\n\n  \nsaw it']), { start: ['saw it'] });
  });

  void it("starts each log with no flow, so a log's opening lines do not join the last log's flow", () => {
    assert.deepEqual(parseChecks(['== start\none', 'orphan\n== start\ntwo']), { start: ['one', 'two'] });
  });
});

void describe('logFiles', () => {
  void it('keeps only log*.txt files, in name order', () => {
    assert.deepEqual(logFiles(['log-2.txt', 'notes.txt', 'log-1.txt']), ['log-1.txt', 'log-2.txt']);
  });
});

void describe('missingScreens', () => {
  void it('names each view a screen has no screenshot at', () => {
    const charts: BuiltChart[] = [{ ...chart([]), nodes: [{ id: 'n', label: 'N', img: { 'phone-light': 'a', 'phone-dark': 'b', 'desktop-light': 'c' } }] }];
    assert.deepEqual(missingScreens(charts, FOUR_VIEWS), ['main/n@desktop-dark']);
  });

  void it('checks only the views the run has', () => {
    const charts: BuiltChart[] = [{ ...chart([]), nodes: [{ id: 'n', label: 'N', img: { 'ios-light': 'a' } }] }];
    assert.deepEqual(missingScreens(charts, IOS_VIEWS), ['main/n@ios-dark']);
  });

  void it('leaves out a screen marked optional', () => {
    const charts: BuiltChart[] = [{ ...chart([]), nodes: [{ id: 'n', label: 'N', img: {}, optional: true }] }];
    assert.deepEqual(missingScreens(charts, FOUR_VIEWS), []);
  });
});

void describe('fillPage', () => {
  const template = '<title>__TITLE__</title><h1>__TITLE__</h1><p>__INTRO__</p><script type="module">/*__PAGE__*/</script>';

  void it("puts the page's script in", () => {
    assert.ok(fillPage(template, '', '', 'start(data);').includes('<script type="module">start(data);</script>'));
  });

  void it("keeps a $& in the page's script as written", () => {
    assert.ok(fillPage(template, '', '', "s.replace(x, '$&')").includes("<script type=\"module\">s.replace(x, '$&')</script>"));
  });

  void it('puts the escaped title in every place the template names it', () => {
    assert.equal(fillPage(template, 'A & B', '', '').split('A &amp; B').length, 3);
  });

  void it('puts the escaped intro in', () => {
    assert.match(fillPage(template, '', 'Made-up <data>', ''), /<p>Made-up &lt;data&gt;<\/p>/);
  });

  void it('keeps a $& in the intro as typed', () => {
    assert.match(fillPage(template, '', 'Costs $& more', ''), /<p>Costs \$&amp; more<\/p>/);
  });

  void it('keeps a $& in the title as typed, in every place', () => {
    assert.equal(fillPage(template, 'Costs $& more', '', '').split('Costs $&amp; more').length, 3);
  });
});

void describe('addChanged', () => {
  void it('keeps the files listed already and adds those just written', () => {
    assert.deepEqual(addChanged(['data.json'], ['img/a.webp']), ['data.json', 'img/a.webp']);
  });

  void it('lists a file written again once', () => {
    assert.deepEqual(addChanged(['data.json', 'img/a.webp'], ['img/a.webp', 'data.json']), ['data.json', 'img/a.webp']);
  });
});

void describe('readPicture', () => {
  const refused = /^Error: cache\/x\.webp is not a simple lossy WebP, as magick makes with -strip -alpha off$/;
  const changed = (edit: (file: Buffer) => void): Buffer => {
    const file = Buffer.from(WEBP_4X4);
    edit(file);
    return file;
  };

  void it("reads the picture's width and height", () => {
    const { width, height } = readPicture(WEBP_2X6, 'x');
    assert.deepEqual([width, height], [2, 6]);
  });

  void it('takes the VP8 chunk with its header', () => {
    assert.deepEqual(readPicture(WEBP_4X4, 'x').chunk, WEBP_4X4.subarray(12));
  });

  void it('keeps the pad byte after a chunk of odd length', () => {
    assert.equal(readPicture(changed((f) => f.writeUInt32LE(47, 16)), 'x').chunk.length, 56);
  });

  void it('refuses a lossless WebP, naming it', () => {
    assert.throws(() => readPicture(changed((f) => f.write('VP8L', 12, 'latin1')), 'cache/x.webp'), refused);
  });

  void it('refuses a file that is not RIFF', () => {
    assert.throws(() => readPicture(changed((f) => f.write('RIFX', 0, 'latin1')), 'cache/x.webp'), refused);
  });

  void it('refuses a VP8 chunk with no start code', () => {
    assert.throws(() => readPicture(changed((f) => f.writeUInt8(0, 23)), 'cache/x.webp'), refused);
  });

  void it('refuses a file shorter than its VP8 chunk says', () => {
    assert.throws(() => readPicture(WEBP_4X4.subarray(0, 60), 'cache/x.webp'), refused);
  });

  void it('refuses a file too short to hold a picture', () => {
    assert.throws(() => readPicture(Buffer.from('junk\n'), 'cache/x.webp'), refused);
  });
});

void describe('packPictures', () => {
  const two = new Map<string, Picture>([['a', readPicture(WEBP_4X4, 'a')], ['b', readPicture(WEBP_2X6, 'b')]]);
  // The two pictures' VP8 chunks are 56 and 54 bytes, each with a 24-byte frame header, after a 44-byte pack header.
  const BOTH = 44 + 24 + 56 + 24 + 54;
  type Made = ReturnType<typeof packPictures>;
  const frameOf = ({ frames }: Made, key: string): NonNullable<Made['frames'][string]> => {
    const frame = frames[key];
    assert.ok(frame, `no frame ${key}`);
    return frame;
  };
  const packOf = (made: Made, file: string): Buffer => {
    const pack = made.packs.get(file);
    assert.ok(pack, `no pack ${file}`);
    return pack;
  };
  const cutOut = (made: Made, key: string): Buffer => {
    const [file, at, size] = frameOf(made, key);
    return Buffer.from(frameFile(packOf(made, file), at, size));
  };

  void it('gives back each picture as the WebP file it came from, cut from its pack', () => {
    const made = packPictures('phone-light', two);
    assert.deepEqual([cutOut(made, 'a'), cutOut(made, 'b')], [WEBP_4X4, WEBP_2X6]);
  });

  void it("puts a view's pictures in one pack named after the view while they fit", () => {
    assert.deepEqual([...packPictures('phone-light', two).packs.keys()], ['img/phone-light-1.webp']);
  });

  void it('fills a pack up to exactly the limit', () => {
    assert.equal(packPictures('v', two, BOTH).packs.size, 1);
  });

  void it('starts the next pack when a picture would pass the limit', () => {
    const made = packPictures('v', two, BOTH - 1);
    assert.deepEqual([frameOf(made, 'a')[0], frameOf(made, 'b')[0]], ['img/v-1.webp', 'img/v-2.webp']);
  });

  void it('puts a picture larger than the limit in a pack of its own, with no empty pack', () => {
    assert.deepEqual([...packPictures('v', two, 10).packs.keys()], ['img/v-1.webp', 'img/v-2.webp']);
  });

  void it('makes no pack for a view with no pictures', () => {
    assert.equal(packPictures('v', new Map()).packs.size, 0);
  });

  void it("gives RIFF the pack's length less its own 8-byte header", () => {
    const pack = packOf(packPictures('v', two), 'img/v-1.webp');
    assert.equal(pack.readUInt32LE(4), pack.length - 8);
  });

  void it('marks the pack animated, with a canvas as wide and as tall as its largest pictures', () => {
    const pack = packOf(packPictures('v', two), 'img/v-1.webp');
    assert.deepEqual([pack.toString('latin1', 8, 16), pack[20], pack.readUIntLE(24, 3) + 1, pack.readUIntLE(27, 3) + 1], ['WEBPVP8X', 2, 4, 6]);
  });

  void it("gives each frame its picture's width and height", () => {
    const made = packPictures('v', two);
    const [file, at] = frameOf(made, 'b');
    const pack = packOf(made, file);
    assert.deepEqual([pack.toString('latin1', at - 24, at - 20), pack.readUIntLE(at - 10, 3) + 1, pack.readUIntLE(at - 7, 3) + 1], ['ANMF', 2, 6]);
  });
});

void describe('pageScript', () => {
  void it('is page.ts as plain JavaScript a browser can run as a module', () => {
    const file = path.join(base, 'page.mjs');
    fs.writeFileSync(file, pageScript());
    assert.equal(spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' }).status, 0);
  });

  void it('holds no </script that would end the inline script early', () => {
    assert.doesNotMatch(pageScript(), /<\/script/i);
  });
});

void describe('build', () => {
  void it('refuses a run with no RUN', async () => {
    await assert.rejects(build({ CHARTS: 'charts.ts' }, base), /RUN and CHARTS are required/);
  });

  void it('refuses a run with no CHARTS', async () => {
    await assert.rejects(build({ RUN: 'run' }, base), /RUN and CHARTS are required/);
  });

  void it('refuses a charts module that exports no CHARTS array', async () => {
    const { run, charts } = makeRun([], 'export const CHARTS = {};\n');
    await assert.rejects(build({ RUN: run, CHARTS: charts }, path.join(base, 'out-bad')), /must export CHARTS, a Chart\[\]/);
  });

  void it("says how many images it made and which screens are missing", async () => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png', 'phone-dark/start--01-open.png'], ONE_CHART);
    assert.equal(await build({ RUN: run, CHARTS: charts }, path.join(base, 'out-count')),
      '2 images; missing: main/open@desktop-light, main/open@desktop-dark');
  });

  void it('says none are missing when every view has its screen', async () => {
    const views = ['phone-light', 'phone-dark', 'desktop-light', 'desktop-dark'];
    const { run, charts } = makeRun(views.map((v) => `${v}/start--01-open.png`), ONE_CHART);
    assert.equal(await build({ RUN: run, CHARTS: charts }, path.join(base, 'out-all')), '4 images; missing: none');
  });

  void describe('changed.json', () => {
    const changedIn = (out: string): unknown => JSON.parse(fs.readFileSync(path.join(out, 'changed.json'), 'utf8'));

    void it('lists every file of a first build', async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-first');
      await build({ RUN: run, CHARTS: charts }, out);
      assert.deepEqual(changedIn(out), ['img/phone-light-1.webp', 'index.html', 'data.json']);
    });

    void it('lists nothing new when a rebuild changes nothing', async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-same');
      await build({ RUN: run, CHARTS: charts }, out);
      fs.rmSync(path.join(out, 'changed.json'));
      await build({ RUN: run, CHARTS: charts }, out);
      assert.deepEqual(changedIn(out), []);
    });

    void it("lists only the retaken screenshot's pack, and data.json for its frame's new length", async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png', 'phone-dark/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-retaken');
      await build({ RUN: run, CHARTS: charts }, out);
      fs.rmSync(path.join(out, 'changed.json'));
      const later = new Date(Date.now() + 60_000);
      fs.utimesSync(path.join(run, 'phone-dark/start--01-open.png'), later, later);
      await withEnv('MAGICK_FRAME', frame2x6, () => build({ RUN: run, CHARTS: charts }, out));
      assert.deepEqual(changedIn(out), ['img/phone-dark-1.webp', 'data.json']);
    });

    void it('lists only data.json when a label changes', async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-label');
      await build({ RUN: run, CHARTS: charts }, out);
      fs.rmSync(path.join(out, 'changed.json'));
      const relabeled = charts.replace(/\.ts$/, '-relabeled.ts');
      fs.writeFileSync(relabeled, ONE_CHART.replace("label: 'Open'", "label: 'Opened'"));
      await build({ RUN: run, CHARTS: relabeled }, out);
      assert.deepEqual(changedIn(out), ['data.json']);
    });

    void it('keeps the files an earlier build listed', async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-kept');
      await build({ RUN: run, CHARTS: charts }, out);
      await build({ RUN: run, CHARTS: charts }, out);
      assert.deepEqual(changedIn(out), ['img/phone-light-1.webp', 'index.html', 'data.json']);
    });

    void it('lists the packs a build wrote before it stopped, so the next build still sends them', async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png', 'phone-dark/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-stopped');
      await withEnv('MAGICK_JUNK', 'phone-dark', () => assert.rejects(build({ RUN: run, CHARTS: charts }, out)));
      assert.deepEqual(changedIn(out), ['img/phone-light-1.webp']);
    });

    void it('takes a file the build removed from img off the files to send', async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-removed');
      fs.mkdirSync(path.join(out, 'img'), { recursive: true });
      fs.writeFileSync(path.join(out, 'img/start--open--phone-light.webp'), '');
      fs.writeFileSync(path.join(out, 'changed.json'), '["img/start--open--phone-light.webp"]');
      await build({ RUN: run, CHARTS: charts }, out);
      assert.deepEqual(changedIn(out), ['img/phone-light-1.webp', 'index.html', 'data.json']);
    });

    void it('refuses a changed.json that is not a list of paths before making any image', async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-changed-bad-first');
      fs.mkdirSync(out);
      fs.writeFileSync(path.join(out, 'changed.json'), '{}');
      await assert.rejects(build({ RUN: run, CHARTS: charts }, out));
      assert.equal(fs.existsSync(path.join(out, 'cache/start--open--phone-light.webp')), false);
    });

    void it('refuses a changed.json that is not a list of paths, naming it', async () => {
      const { run, charts } = makeRun([], ONE_CHART);
      const out = path.join(base, 'out-changed-bad');
      fs.mkdirSync(out);
      fs.writeFileSync(path.join(out, 'changed.json'), '{}');
      await assert.rejects(build({ RUN: run, CHARTS: charts }, out), { message: `${out}/changed.json must be a list of file paths` });
    });
  });

  void it('makes each image with magick at half size, as a simple lossy WebP', async () => {
    const { run, charts } = makeRun(['desktop-dark/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-magick');
    fs.rmSync(magickLog, { force: true });
    await build({ RUN: run, CHARTS: charts }, out);
    assert.deepEqual(magickCalls(), [`${run}/desktop-dark/start--01-open.png -resize 50% -quality 80 -strip -alpha off ${out}/cache/start--open--desktop-dark.webp`]);
  });

  void it('remakes an image whose screenshot was retaken since', async () => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-retaken');
    await build({ RUN: run, CHARTS: charts }, out);
    const later = new Date(Date.now() + 60_000);
    fs.utimesSync(path.join(run, 'phone-light/start--01-open.png'), later, later);
    fs.rmSync(magickLog, { force: true });
    await build({ RUN: run, CHARTS: charts }, out);
    assert.equal(magickCalls().length, 1);
  });

  void it('does not remake an image exactly as new as its screenshot', async () => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-same-time');
    await build({ RUN: run, CHARTS: charts }, out);
    const now = new Date();
    fs.utimesSync(path.join(run, 'phone-light/start--01-open.png'), now, now);
    fs.utimesSync(path.join(out, 'cache/start--open--phone-light.webp'), now, now);
    fs.rmSync(magickLog, { force: true });
    await build({ RUN: run, CHARTS: charts }, out);
    assert.deepEqual(magickCalls(), []);
  });

  void it('does not remake an image the out folder already holds', async () => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-again');
    await build({ RUN: run, CHARTS: charts }, out);
    fs.rmSync(magickLog, { force: true });
    await build({ RUN: run, CHARTS: charts }, out);
    assert.deepEqual(magickCalls(), []);
  });

  void it('keeps the pictures a stopped build made, so the next build makes only the rest', async () => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png', 'phone-dark/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-stopped-again');
    await withEnv('MAGICK_FAIL', 'phone-dark', () => assert.rejects(build({ RUN: run, CHARTS: charts }, out)));
    fs.rmSync(magickLog, { force: true });
    await build({ RUN: run, CHARTS: charts }, out);
    assert.deepEqual(magickCalls().map((call) => call.split(' ').at(-1)), [`${out}/cache/start--open--phone-dark.webp`]);
  });

  void it('refuses a picture magick made that is not a simple lossy WebP, naming its file', async () => {
    const { run, charts } = makeRun(['phone-dark/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-junk');
    await withEnv('MAGICK_JUNK', 'phone-dark', () => assert.rejects(build({ RUN: run, CHARTS: charts }, out),
      { message: 'cache/start--open--phone-dark.webp is not a simple lossy WebP, as magick makes with -strip -alpha off' }));
  });

  void it('remakes a picture the last build refused, so the next build gets past it', async () => {
    const { run, charts } = makeRun(['phone-dark/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-junk-again');
    await withEnv('MAGICK_JUNK', 'phone-dark', () => assert.rejects(build({ RUN: run, CHARTS: charts }, out)));
    fs.rmSync(magickLog, { force: true });
    await build({ RUN: run, CHARTS: charts }, out);
    assert.deepEqual(magickCalls().map((call) => call.split(' ').at(-1)), [`${out}/cache/start--open--phone-dark.webp`]);
  });

  void it('removes a file in img the page no longer uses', async () => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
    const out = path.join(base, 'out-stale');
    fs.mkdirSync(path.join(out, 'img'), { recursive: true });
    fs.writeFileSync(path.join(out, 'img/start--open--phone-light.webp'), '');
    await build({ RUN: run, CHARTS: charts }, out);
    assert.deepEqual(fs.readdirSync(path.join(out, 'img')), ['phone-light-1.webp']);
  });


  void describe("the skill's page and its data", () => {
    let page = '';
    let data = '';
    before(async () => {
      const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART, { 'log.txt': '== start\nsaw it' });
      const out = path.join(base, 'out-page');
      await build({ RUN: run, CHARTS: charts, TITLE: 'Sign-in flow', INTRO: 'Made-up data.' }, out);
      page = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
      data = fs.readFileSync(path.join(out, 'data.json'), 'utf8');
    });

    void it('has TITLE as the page title', () => {
      assert.ok(page.includes('<title>Sign-in flow</title>'));
    });

    void it("has INTRO before the template's own introduction", () => {
      assert.ok(page.includes('Made-up data. Each box'));
    });

    void it('keeps the charts out of the page, in data.json', () => {
      assert.deepEqual([page.includes('"label":"Open"'), data.includes('"label":"Open"')], [false, true]);
    });

    void it('has what the logs checked in its data', () => {
      assert.ok(data.includes('"checks":{"start":["saw it"]}'));
    });

    void it('has the four phone and desktop views in its data when VIEWS is unset', () => {
      assert.ok(data.includes(`"views":${JSON.stringify(FOUR_VIEWS)}`));
    });

    void it('has where each screen sits in its pack in its data', () => {
      assert.ok(data.includes('"frames":{"start--open--phone-light":["img/phone-light-1.webp",68,56]}'));
    });

    void it('has no aspect in its data when ASPECT is unset', () => {
      assert.doesNotMatch(data, /"aspect"/);
    });
  });

  void describe('a run with its own VIEWS', () => {
    const ios = { VIEWS: 'ios-light:iOS light,ios-dark:iOS dark' };
    const dataOf = (out: string): string => fs.readFileSync(path.join(out, 'data.json'), 'utf8');

    void it('reads the screenshots of the views VIEWS names and lists the screens missing at them', async () => {
      const { run, charts } = makeRun(['ios-light/start--01-open.png', 'desktop-dark/start--01-open.png'], ONE_CHART);
      const summary = await build({ RUN: run, CHARTS: charts, ...ios }, path.join(base, 'out-ios-count'));
      assert.equal(summary.split('\n')[0], '1 images; missing: main/open@ios-dark');
    });

    void it('has the views and their labels in its data', async () => {
      const { run, charts } = makeRun(['ios-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-ios-views');
      await build({ RUN: run, CHARTS: charts, ...ios }, out);
      assert.ok(dataOf(out).includes('"views":[["ios-light","iOS light"],["ios-dark","iOS dark"]]'));
    });

    void it('has ASPECT in its data', async () => {
      const { run, charts } = makeRun(['ios-light/start--01-open.png'], ONE_CHART);
      const out = path.join(base, 'out-ios-aspect');
      await build({ RUN: run, CHARTS: charts, ...ios, ASPECT: '2.1641' }, out);
      assert.ok(dataOf(out).includes('"aspect":2.1641'));
    });

    void it('reads the log from phone-light, which VIEWS does not name, and says nothing more', async () => {
      const { run, charts } = makeRun(['ios-light/start--01-open.png'], ONE_CHART, { 'log.txt': '== start\nsaw it' });
      const out = path.join(base, 'out-ios-log');
      const summary = await build({ RUN: run, CHARTS: charts, ...ios }, out);
      assert.deepEqual([summary, dataOf(out).includes('"checks":{"start":["saw it"]}')], ['1 images; missing: main/open@ios-dark', true]);
    });

    void it('says where the log goes when VIEWS names no phone-light and no log was read', async () => {
      const { run, charts } = makeRun(['ios-light/start--01-open.png'], ONE_CHART);
      const summary = await build({ RUN: run, CHARTS: charts, ...ios }, path.join(base, 'out-ios-nolog'));
      assert.equal(summary.split('\n')[1], `no checks read: the run's log goes in ${run}/phone-light, whichever views VIEWS names`);
    });

    void it('refuses a VIEWS it cannot read', async () => {
      const { run, charts } = makeRun([], ONE_CHART);
      await assert.rejects(build({ RUN: run, CHARTS: charts, VIEWS: 'ios-light,ios-light' }, path.join(base, 'out-bad-views')), /VIEWS names "ios-light" twice/);
    });

    void it('refuses an ASPECT it cannot read', async () => {
      const { run, charts } = makeRun([], ONE_CHART);
      await assert.rejects(build({ RUN: run, CHARTS: charts, ASPECT: 'tall' }, path.join(base, 'out-bad-aspect')), /ASPECT must be a positive number/);
    });
  });

  void it('reads checks only from the log*.txt files', async () => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART, { 'notes.txt': '== start\nnot a check' });
    const out = path.join(base, 'out-notes');
    await build({ RUN: run, CHARTS: charts }, out);
    assert.ok(fs.readFileSync(path.join(out, 'data.json'), 'utf8').includes('"checks":{}'));
  });

  void it('titles the page Flowchart and writes to the working folder when neither is given', async () => {
    const { run, charts } = makeRun([], ONE_CHART);
    const out = path.join(base, 'out-default');
    fs.mkdirSync(out);
    const cwd = process.cwd();
    process.chdir(out);
    try {
      await build({ RUN: run, CHARTS: charts }, undefined);
    } finally {
      process.chdir(cwd);
    }
    assert.ok(fs.readFileSync(path.join(out, 'index.html'), 'utf8').includes('<title>Flowchart</title>'));
  });
});

void describe('build.ts run as a script', () => {
  const out = path.join(base, 'out-script');
  let stdout = '';
  before(() => {
    const { run, charts } = makeRun(['phone-light/start--01-open.png'], ONE_CHART);
    stdout = spawnSync(process.execPath, [BUILD, out], { cwd: base, env: { ...process.env, RUN: run, CHARTS: charts }, encoding: 'utf8' }).stdout;
  });

  void it('writes to the out folder named on the command line', () => {
    assert.ok(fs.existsSync(path.join(out, 'index.html')));
  });

  void it("prints the build's summary as one line", () => {
    assert.match(stdout, /^[^\n]+ images; missing: [^\n]+\n$/);
  });
});
