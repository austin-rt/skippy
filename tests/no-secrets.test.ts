import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { addedLines, credential, decide, sources } from '../hooks/no-secrets.ts';
import type { HookInput } from '../hooks/lib.ts';

// The person's own git config could change what git diff prints.
process.env['GIT_CONFIG_GLOBAL'] = '/dev/null';
process.env['GIT_CONFIG_NOSYSTEM'] = '1';
const HOOK = fileURLToPath(new URL('../hooks/no-secrets.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-no-secrets-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

// Built from parts, so this file carries no credential shape of its own.
const GITHUB_TOKEN = `ghp_${'A'.repeat(36)}`;
const CREDENTIALS: [kind: string, value: string][] = [
  ['a GitHub token', GITHUB_TOKEN],
  ['a GitHub token', `github_pat_${'a'.repeat(82)}`],
  ['an AWS access key id', `AKIA${'B'.repeat(16)}`],
  ['a private key', ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ')],
  ['a Slack token', `xoxb-${'1'.repeat(12)}`],
  ['a Stripe key', ['sk', 'live', 'a'.repeat(24)].join('_')],
  ['an Anthropic key', ['sk', 'ant', 'a'.repeat(30)].join('-')],
  ['an OpenAI key', ['sk', 'proj', 'a'.repeat(30)].join('-')],
  ['an OpenAI key', ['sk-', 'a'.repeat(20), 'T3Blbk', 'FJ', 'b'.repeat(20)].join('')],
  ['a Google API key', ['AI', 'za', 'c'.repeat(35)].join('')],
  ['an npm token', `npm_${'d'.repeat(36)}`],
  ['a JSON web token', ['eyJ', 'x'.repeat(12), '.eyJ', 'y'.repeat(12), '.', 'z'.repeat(12)].join('')],
];

const workspace = path.join(base, 'workspace');
const repo = path.join(workspace, 'repo');
fs.mkdirSync(repo, { recursive: true });
fs.writeFileSync(path.join(workspace, '.agent-workspace'), '');
spawnSync('git', ['init', '-q', repo]);
const git = (...args: string[]): void => {
  spawnSync('git', ['-C', repo, ...args]);
};
fs.writeFileSync(path.join(repo, 'tracked.txt'), 'clean\n');
git('add', 'tracked.txt');
git('-c', 'user.name=t', '-c', 'user.email=t', 'commit', '-q', '-m', 'start');
fs.writeFileSync(path.join(repo, 'tracked.txt'), `clean\nkey=${GITHUB_TOKEN}\n`);

void describe('credential', () => {
  for (const [kind, value] of CREDENTIALS) {
    void it(`finds ${kind} shaped like ${value.slice(0, 8)}`, () => {
      assert.equal(credential(`x ${value} y`), kind);
    });
  }

  void it('finds nothing in a token one character short', () => {
    assert.equal(credential(GITHUB_TOKEN.slice(0, -1)), null);
  });
});

void describe('addedLines', () => {
  void it('gives the added lines of each file, not the removed or unchanged ones', () => {
    const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/y b/y\n--- /dev/null\n+++ b/y\n+more\n';
    assert.deepEqual(addedLines(diff, 'change'), [{ where: 'the change to x', text: 'new' }, { where: 'the change to y', text: 'more' }]);
  });

  void it('keeps an added line whose own text starts with ++, which prints as +++', () => {
    const diff = 'diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -0,0 +1 @@\n+++ hidden\n';
    assert.deepEqual(addedLines(diff, 'change'), [{ where: 'the change to x', text: '++ hidden' }]);
  });
});

void describe('sources', () => {
  const staged = path.join(repo, 'staged.txt');
  fs.writeFileSync(staged, `${GITHUB_TOKEN}\n`);
  git('add', 'staged.txt');
  const bash = (command: string): HookInput => ({ tool_name: 'Bash', tool_input: { command }, cwd: repo });

  void it('reads a commit message and the staged change it records', () => {
    assert.deepEqual(sources(bash('git commit -m "a b"')), [
      { where: 'the commit message', text: '-m a b' },
      { where: 'the change to staged.txt', text: GITHUB_TOKEN },
    ]);
    assert.deepEqual(where('git commit -m x'), ALL);
  });

  void it('reads the tracked changes too when the commit takes -a', () => {
    assert.deepEqual(sources(bash('git commit -am x')).map((s) => s.where), [
      'the commit message', 'the staged change to staged.txt', 'the change to tracked.txt']);
  });

  void it('reads the texts a call posts', () => {
    assert.deepEqual(sources({ tool_name: 'mcp__github__add_issue_comment', tool_input: { body: 'b' } }), [
      { where: 'the GitHub call', text: 'b' }]);
  });
});

void describe('decide', () => {
  void it('denies a post that carries a credential, naming its kind and where', () => {
    const result = decide({ tool_name: 'mcp__github__add_issue_comment', tool_input: { body: GITHUB_TOKEN }, cwd: workspace });
    assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(result.hookSpecificOutput.permissionDecisionReason, /the GitHub call carries what looks like a GitHub token\./u);
  });

  void it('names no credential value in its reason', () => {
    const result = decide({ tool_name: 'mcp__github__add_issue_comment', tool_input: { body: GITHUB_TOKEN }, cwd: workspace });
    assert.equal(result?.hookSpecificOutput.permissionDecisionReason.includes(GITHUB_TOKEN), false);
  });

  void it('denies a git add of a file with a credential chained before the commit', () => {
    const chain = path.join(workspace, 'chain');
    spawnSync('git', ['init', '-q', chain]);
    fs.writeFileSync(path.join(chain, 'a.txt'), `${GITHUB_TOKEN}\n`);
    const result = decide({ tool_name: 'Bash', tool_input: { command: 'git add a.txt && git commit -m x' }, cwd: chain });
    assert.match(result?.hookSpecificOutput.permissionDecisionReason ?? '', /the untracked file a\.txt carries what looks like a GitHub token/u);
  });

  void it("denies a commit whose changes git could not print in full", () => {
    const result = decide({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: repo }, 10);
    assert.match(result?.hookSpecificOutput.permissionDecisionReason ?? '', /a change or an untracked file in the repository was too large to read in full/u);
  });

  void it('gives no decision for a post with no credential', () => {
    assert.equal(decide({ tool_name: 'mcp__github__add_issue_comment', tool_input: { body: 'fine' }, cwd: workspace }), null);
  });

  void it('gives no decision outside an acme workspace', () => {
    assert.equal(decide({ tool_name: 'mcp__github__add_issue_comment', tool_input: { body: GITHUB_TOKEN }, cwd: base }), null);
  });

  void it('finds the workspace from the process folder when the input names none', () => {
    const before = process.cwd();
    process.chdir(workspace);
    const result = decide({ tool_name: 'mcp__github__add_issue_comment', tool_input: { body: GITHUB_TOKEN } });
    process.chdir(before);
    assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
  });
});

void describe('the hook as a command', () => {
  const run = (input: string): string => spawnSync('node', [HOOK], { input, encoding: 'utf8' }).stdout;

  void it('prints the deny for a commit whose change carries a credential', () => {
    const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: repo });
    assert.match(run(input), /the change to staged.txt carries what looks like a GitHub token/u);
  });
});
