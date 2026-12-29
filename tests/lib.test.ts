import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import './scope.ts';
import { callRoot, configure, covered, listed, loadSettings, named, readState, root, scriptFile, settings, settingsFile, statePath, writeState, type HookInput } from '../hooks/lib.ts';

const LIB = fileURLToPath(new URL('../hooks/lib.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-lib-')));
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-lib-out-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
fs.mkdirSync(path.join(base, 'repo', 'src'), { recursive: true });
const given = { ...settings };
afterEach(() => {
  configure(given);
});
after(() => {
  for (const folder of [base, outside]) fs.rmSync(folder, { recursive: true, force: true });
});

const bash = (command: string, cwd = outside): HookInput => ({ tool_name: 'Bash', tool_input: { command }, cwd });

void describe('root', () => {
  void it('finds the marker in a folder above', () => {
    assert.equal(root(path.join(base, 'repo', 'src')), base);
  });

  void it('gives null where no folder above holds a marker file, a folder of that name included', () => {
    const other = path.join(outside, 'other');
    fs.mkdirSync(path.join(other, '.agent-workspace'), { recursive: true });
    assert.equal(root(other), null);
  });
});

void describe('callRoot', () => {
  void it('finds the workspace a Bash command changes into from a session folder outside it', () => {
    assert.equal(callRoot(bash(`cd ${path.join(base, 'repo')} && git commit -m x`), ''), base);
  });

  void it('finds the workspace the session started in once its folder has moved outside it', () => {
    assert.equal(callRoot({ tool_name: 'Read', cwd: outside }, path.join(base, 'repo')), base);
  });

  void it('gives null when neither the session folder, a cd nor the start folder reaches a workspace', () => {
    assert.equal(callRoot(bash(`cd ${os.tmpdir()} && ls`), outside), null);
  });
});

void describe('covered', () => {
  void it('covers only a call in the workspace the settings name', () => {
    assert.equal(covered(bash('ls', base), false), true);
    assert.equal(covered(bash('ls'), true), false);
  });

  void it('covers every folder when the settings name no workspace', () => {
    configure({ within: null });
    assert.equal(covered(bash('ls'), false), true);
  });

  void it('stays out of a workspace whose own install answers', () => {
    configure({ within: null, except: '.agent-workspace' });
    assert.equal(covered(bash('ls', base), true), false);
  });

  void it('asks the settings about a call outside the workspace, telling them whether the hook guards everywhere', () => {
    configure({ outside: (_data, everywhere) => everywhere });
    assert.deepEqual([covered(bash('ls'), true), covered(bash('ls'), false)], [true, false]);
  });
});

void describe('listed', () => {
  const checkout = (origin: string): string => {
    const folder = fs.mkdtempSync(path.join(outside, 'checkout-'));
    for (const args of [['init', '-q'], ['remote', 'add', 'origin', origin]]) spawnSync('git', ['-C', folder, ...args]);
    return folder;
  };

  void it('takes a repository by its origin', () => {
    assert.equal(listed(checkout('git@github.com-work:acme/api.git')), true);
    assert.equal(listed(checkout('https://github.com/other/api')), false);
    assert.equal(listed(outside), false);
  });

  void it('takes every repository when the settings name none', () => {
    configure({ repositories: null });
    assert.equal(listed(outside), true);
  });
});

void describe('the settings file', () => {
  void it('is ~/.claude/skippy.json unless SKIPPY_CONFIG names another', () => {
    assert.equal(settingsFile({}), path.join(os.homedir(), '.claude', 'skippy.json'));
    assert.equal(settingsFile({ SKIPPY_CONFIG: '/x.json' }), '/x.json');
  });

  void it('sets what it holds, reads ~ as the home folder, and leaves the rest', () => {
    const file = path.join(base, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ records: '~/passes', base: 'main', except: 3, prod: ['a', 1], on: 'pr-gate', off: ['no-secrets'] }));
    loadSettings(file);
    assert.deepEqual([settings.records, settings.base, settings.except, settings.prod, settings.on, settings.off, settings.within],
      [path.join(os.homedir(), 'passes'), 'main', null, ['a'], [], ['no-secrets'], '.agent-workspace']);
  });

  void it('is not read by a hook whose settings are set in code', () => {
    const file = path.join(base, 'person.json');
    fs.writeFileSync(file, JSON.stringify({ base: 'main' }));
    const baseWith = (configured: string): string => spawnSync(process.execPath, ['--input-type=module', '-e',
      `import { configure, output, runHook, settings } from ${JSON.stringify(LIB)}; ${configured} runHook(() => output('deny', settings.base));`],
    { input: '{}', encoding: 'utf8', env: { ...process.env, SKIPPY_CONFIG: file } }).stdout;
    assert.match(baseWith(''), /"permissionDecisionReason":"main"/u);
    assert.match(baseWith("configure({ base: 'trunk' });"), /"permissionDecisionReason":"trunk"/u);
  });

  void it('changes nothing when it is missing', () => {
    loadSettings(path.join(base, 'none.json'));
    assert.deepEqual(settings, given);
  });
});

void describe('named', () => {
  void it('prefixes the plugin name, and nothing when there is none', () => {
    assert.equal(named('locate'), 'skippy:locate');
    configure({ plugin: '' });
    assert.equal(named('locate'), 'locate');
  });
});

void describe('a hook state file', () => {
  void it('reads its fields over the fallback, and the fallback when it is missing or holds no object', () => {
    const file = path.join(base, 'state', 'deep', 's1.json');
    assert.deepEqual(readState(file, { given: [], serena: null }), { given: [], serena: null });
    writeState(file, { given: ['api'] });
    assert.deepEqual(readState(file, { given: [], serena: null }), { given: ['api'], serena: null });
    fs.writeFileSync(file, '"not an object"');
    assert.deepEqual(readState(file, { given: [] }), { given: [] });
  });

  void it('is named after the session and the agent, keeping only letters, digits, - and _, and skipping an empty id', () => {
    assert.equal(statePath('hook', '../a b-1_c', '', 's 1'), path.join(os.tmpdir(), 'hook', 'ab-1_c-s1.json'));
  });
});

void describe('scriptFile', () => {
  void it('reads a regular file, and gives null for a folder, a missing file and one it cannot read', { skip: process.getuid?.() === 0 }, () => {
    const file = path.join(base, 'script.sh');
    fs.writeFileSync(file, 'ls');
    assert.equal(scriptFile(file), 'ls');
    fs.chmodSync(file, 0o000);
    assert.deepEqual([scriptFile(file), scriptFile(base), scriptFile(path.join(base, 'none.sh'))], [null, null, null]);
  });
});

void describe('a call the hook cannot read', () => {
  void it('gets no decision, and a refusal ending with the closing sentence under strict', () => {
    const script = (strict: string): string => `import { configure, runHook } from ${JSON.stringify(LIB)};
      configure({ strict: () => ${strict} }); runHook(() => null);`;
    const answer = (strict: string): string =>
      spawnSync(process.execPath, ['--input-type=module', '-e', script(strict)], { input: 'not json', encoding: 'utf8' }).stdout;
    assert.equal(answer('null'), '');
    assert.match(answer('"Ask first."'), /"permissionDecision":"deny".*Ask first\."\}\}$/u);
  });
});
