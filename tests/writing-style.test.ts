import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { banned, bashProse, decide, prose, type Prose } from '../hooks/writing-style.ts';

const HOOK = fileURLToPath(new URL('../hooks/writing-style.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-writing-style-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const DASH = String.fromCodePoint(0x2014);
const md = (value: string): Prose => ({ where: 'w', text: value, markdown: true });
const plain = (value: string): Prose => ({ where: 'w', text: value, markdown: false });

void describe('banned', () => {
  const FOUND: [text: string, found: string][] = [
    [`one ${DASH} two`, 'an em dash'],
    ['one; two', 'a semicolon'],
    ['It honestly works.', 'the hedge "honestly"'],
    ['This is Genuinely done.', 'the hedge "Genuinely"'],
    ['It is worth noting that it runs.', 'the hedge "worth noting"'],
    ['See #12 for it.', 'a bare citation, #12'],
    ['See acme/api#12.', 'a bare citation, acme/api#12'],
    ['See https://github.com/acme/api/pull/12 for it.', 'a raw URL'],
  ];
  for (const [value, found] of FOUND) {
    void it(`finds ${found} in ${JSON.stringify(value)}`, () => {
      assert.equal(banned(md(value)), found);
    });
  }

  const CLEAN = ['See [#12](https://github.com/acme/api/issues/12) for it.', 'Closes #12', 'fixes acme/api#3',
    'Run `a; b` first.', '```sh\na; b\n```', '> one; two', 'A dash - and an en dash – pass.', 'A path such as a/#12 passes.'];
  for (const value of CLEAN) {
    void it(`finds nothing in ${JSON.stringify(value)}`, () => {
      assert.equal(banned(md(value)), null);
    });
  }

  void it('lets a commit message cite #N beside a URL, and a URL alone, since it renders no link', () => {
    assert.deepEqual([banned(plain('Ships #12 https://github.com/acme/api/issues/12')), banned(plain('See https://x.test')),
      banned(plain('Ships #12'))], [null, null, 'a bare citation, #12']);
  });
});

void describe('bashProse', () => {
  fs.writeFileSync(path.join(base, 'body.md'), 'from the file');

  void it("reads git commit's -m texts, --message= and its -F file as one message", () => {
    assert.deepEqual(bashProse('git commit -m one --message=two -F body.md', base),
      [{ where: 'the commit message', text: 'one\n\ntwo\n\nfrom the file', markdown: false }]);
  });

  void it('reads no message from a commit with none, or a git command that commits nothing', () => {
    assert.deepEqual(bashProse('git commit --no-edit; git show -m HEAD', base), []);
  });

  void it('reads the title, body and body file of gh text, and nothing from a gh read', () => {
    assert.deepEqual(bashProse('gh pr create --title t --body b --body-file body.md; gh pr view 1 --jq ".a; .b"', base).map((p) => p.text),
      ['t', 'b', 'from the file']);
  });

  void it("reads no file a body option names when it is no file", () => {
    assert.deepEqual(bashProse('gh issue comment 1 -F missing.md', base), []);
  });

  void it("reads gh api's body, title and message fields, and a field from a file, but no other field", () => {
    assert.deepEqual(bashProse('gh api x -f body=b -F title=@body.md --raw-field state=open -F body=@missing.md', base).map((p) => p.text),
      ['b', 'from the file']);
  });

  void it("reads nothing from another gh command, even a field it passes on such as a workflow's input", () => {
    assert.deepEqual(bashProse('gh run view 1 --log; gh workflow run w -f body=x', base), []);
  });

  void it('reads a file after a cd from the folder the cd moved to, and a bare cd as the home folder', () => {
    const sub = path.join(base, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'm.md'), 'in sub');
    const home = process.env['HOME'];
    process.env['HOME'] = sub;
    const found = [...bashProse('cd sub && git commit -F m.md', base), ...bashProse('cd; git commit -F m.md', base)].map((p) => p.text);
    process.env['HOME'] = home;
    assert.deepEqual(found, ['in sub', 'in sub']);
  });

  void it('reads nothing from a runner that runs neither git nor gh', () => {
    assert.deepEqual(bashProse('sudo ls', base), []);
  });
});

void describe('prose', () => {
  void it("reads a GitHub call's title, body and message, not the files it writes", () => {
    const input = { title: 't', body: 'b', message: 'm', content: 'x; y' };
    assert.deepEqual(prose({ tool_name: 'mcp__github__create_or_update_file', tool_input: input }).map((p) => p.text), ['t', 'b', 'm']);
  });

  void it("reads a chat post's text, and nothing from a chat read", () => {
    assert.deepEqual([...prose({ tool_name: 'mcp__chat__send', tool_input: { text: 'hi' } }),
      ...prose({ tool_name: 'mcp__chat__read', tool_input: { text: 'hi' } })].map((p) => p.where), ['the chat post']);
  });

  void it('reads a Bash command from the process folder when the input names none, and nothing from no tool', () => {
    assert.deepEqual([prose({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }).length, prose({}).length], [1, 0]);
  });
});

void describe('decide', () => {
  void it('denies a post with a banned pattern, naming it and where', () => {
    const reason = decide({ tool_name: 'Bash', tool_input: { command: 'gh pr comment 1 --body "a; b"' }, cwd: base })
      ?.hookSpecificOutput.permissionDecisionReason ?? '';
    assert.match(reason, /the gh text has a semicolon, which the Writing style rules ban\./u);
  });

  void it('gives no decision for clean prose', () => {
    assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'git commit -m "A clean message."' }, cwd: base }), null);
  });

  void it('gives no decision outside an acme workspace', () => {
    assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'git commit -m "a; b"' }, cwd: os.tmpdir() }), null);
  });

  void it('finds the workspace from the process folder when the input names none', () => {
    const before = process.cwd();
    process.chdir(base);
    const result = decide({ tool_name: 'Bash', tool_input: { command: 'git commit -m "a; b"' } });
    process.chdir(before);
    assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
  });
});

void describe('the hook as a command', () => {
  void it('prints the deny for a chat post with an em dash', () => {
    const input = JSON.stringify({ tool_name: 'mcp__chat__send', tool_input: { text: `a ${DASH} b` }, cwd: base });
    assert.match(spawnSync('node', [HOOK], { input, encoding: 'utf8' }).stdout, /has an em dash/u);
  });
});
