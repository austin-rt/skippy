import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compose, expand } from '../scripts/compose.ts';

const SCRIPT = fileURLToPath(new URL('../scripts/compose.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-compose-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const write = (folder: string, files: Record<string, string>): string => {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(base, folder, name)), { recursive: true });
    fs.writeFileSync(path.join(base, folder, name), text);
  }
  return path.join(base, folder);
};
const source = write('package', {
  'rules/testing.md': '# Testing\n\nTest it.\n\n## Layers\n',
  '.rulesync/skills/share/SKILL.md': '---\nname: share\n---\n# Share\n\nAsk <plugin>:locate.\n',
  '.rulesync/skills/share/helper.ts': 'package helper\n',
  '.rulesync/skills/left/SKILL.md': 'left out\n',
});
const layer = (name: string, files: Record<string, string> = {}): string =>
  write(name, { 'layer.json': JSON.stringify({ plugin: 'acme', take: ['skills/share'] }), ...files });
const composed = (name: string, files: Record<string, string> = {}): string => {
  const out = path.join(base, `${name}-out`);
  compose(layer(name, files), out, source);
  return out;
};
const read = (...file: string[]): string => fs.readFileSync(path.join(...file), 'utf8');
const share = 'skills/share/SKILL.md';

void describe('expand', () => {
  const file = '---\nname: x\n---\n\n# Title\n\n## Part\n#!/bin/sh\n';

  void it('puts the file in place of its line, its headings moved down and its frontmatter left out', () => {
    assert.equal(expand('# Ours\n\n<!-- skippy a.md +1 -->\n\nMore.\n', () => file), '# Ours\n\n## Title\n\n### Part\n#!/bin/sh\n\nMore.\n');
  });

  void it('keeps the frontmatter of a file whose line opens the markdown', () => {
    assert.equal(expand('<!-- skippy a.md -->\n\nMore.\n', () => file), '---\nname: x\n---\n\n# Title\n\n## Part\n#!/bin/sh\n\nMore.\n');
  });

  void it('leaves a line that only mentions one', () => {
    const text = 'Write `<!-- skippy a.md -->` on its own line.\n';
    assert.equal(expand(text, () => file), text);
  });
});

void describe('compose', () => {
  void it('takes the folders the layer names and no other', () => {
    assert.deepEqual(fs.readdirSync(path.join(composed('taken'), 'skills')), ['share']);
  });

  void it('takes every file of a folder', () => {
    assert.equal(read(composed('whole'), 'skills/share/helper.ts'), 'package helper\n');
  });

  void it("names the team's plugin where the package leaves it open", () => {
    assert.match(read(composed('plugin'), share), /Ask acme:locate\./u);
  });

  void it("puts the layer's file over the package's, with the package's text where it asks for it", () => {
    const out = composed('over', { [share]: '<!-- skippy .rulesync/skills/share/SKILL.md -->\n\nAnd ours.\n' });
    assert.equal(read(out, share), '---\nname: share\n---\n# Share\n\nAsk acme:locate.\n\nAnd ours.\n');
  });

  void it('leaves its own settings out of what rulesync reads', () => {
    assert.equal(fs.existsSync(path.join(composed('settings'), 'layer.json')), false);
  });

  void it('fails on a layer that names no plugin, takes what is not here or includes a missing file', () => {
    const bad = write('bad', { 'layer.json': '{"take":[]}' });
    const none = write('none', { 'layer.json': '{"plugin":"acme","take":["skills/none"]}' });
    const missing = layer('missing', { 'rules/a.md': '<!-- skippy rules/none.md -->\n' });
    assert.throws(() => { compose(bad, path.join(base, 'bad-out'), source); }, /needs a plugin name/u);
    assert.throws(() => { compose(none, path.join(base, 'none-out'), source); }, /ENOENT/u);
    assert.throws(() => { compose(missing, path.join(base, 'missing-out'), source); }, /ENOENT/u);
  });
});

void describe('the command', () => {
  void it('composes from this package, and fails without both folders', () => {
    const own = write('command', { 'layer.json': '{"plugin":"acme","take":["skills/ponytail"]}', 'rules/a.md': '<!-- skippy rules/testing.md -->\n' });
    const out = path.join(base, 'command-out');
    assert.equal(spawnSync(process.execPath, [SCRIPT, own, out]).status, 0);
    assert.match(read(out, 'rules/a.md'), /^# Testing\n/u);
    assert.equal(spawnSync(process.execPath, [SCRIPT, own]).status, 1);
  });
});
