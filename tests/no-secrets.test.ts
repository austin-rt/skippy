import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { addedLines, bashSources, credential, decide, sources, strings } from '../hooks/no-secrets.ts';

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

void describe('bashSources', () => {
  const staged = path.join(repo, 'staged.txt');
  fs.writeFileSync(staged, `${GITHUB_TOKEN}\n`);
  git('add', 'staged.txt');
  fs.writeFileSync(path.join(repo, 'message.txt'), 'the message');
  const where = (command: string, cwd = repo): string[] => (bashSources(command, cwd) ?? []).map((s) => s.where);
  const ALL = ['the commit message', 'the change to staged.txt', 'the change to tracked.txt', 'the untracked file message.txt'];

  void it('reads a commit message and every change since HEAD, staged or not, and the untracked files', () => {
    assert.deepEqual(bashSources('git commit -m "a b"', repo)?.slice(0, 2), [
      { where: 'the commit message', text: '-m a b' },
      { where: 'the change to staged.txt', text: GITHUB_TOKEN },
    ]);
    assert.deepEqual(where('git commit -m x'), ALL);
  });

  void it('reads the message file -F or --file names', () => {
    assert.deepEqual(where('git commit -F message.txt; git commit --file=message.txt').filter((w) => w.startsWith('the message file')),
      ['the message file message.txt', 'the message file message.txt']);
  });

  void it('reads the repository git -C names, past a -c and its value', () => {
    assert.deepEqual(where(`git -c a=b -C ${repo} commit -m x`, base), ALL);
  });

  void it('reads no repository from a -C with no folder', () => {
    assert.deepEqual(where('git -C'), []);
  });

  void it('reads the repository a cd moved to', () => {
    assert.deepEqual(where('cd repo && git commit -m x', workspace), ALL);
  });

  void it('reads the repository the line runs in past a cd that only a subshell or a substitution makes', () => {
    assert.deepEqual([where(`(cd ${base} && true); git commit -m x`), where(`$(cd ${base} && pwd) >/dev/null; git commit -m x`)],
      [ALL, ALL]);
  });

  void it('reads nothing from a git command that commits nothing', () => {
    assert.deepEqual(bashSources('git status', repo), []);
  });

  void it('reads the index before a first commit, and nothing outside a repository', () => {
    const fresh = path.join(base, 'fresh');
    spawnSync('git', ['init', '-q', fresh]);
    fs.writeFileSync(path.join(fresh, 'a.txt'), 'x\n');
    spawnSync('git', ['-C', fresh, 'add', 'a.txt']);
    assert.deepEqual([where('git commit -m x', fresh), where('git commit -m x', base)],
      [['the commit message', 'the change to a.txt'], ['the commit message']]);
  });

  void it('gives null when git prints more than it may read', () => {
    assert.equal(bashSources('git commit -m x', repo, 10), null);
  });

  void it('gives null when only the unstaged change runs past the limit', () => {
    const unstaged = path.join(base, 'unstaged');
    spawnSync('git', ['init', '-q', unstaged]);
    fs.writeFileSync(path.join(unstaged, 'a.txt'), 'x\n');
    spawnSync('git', ['-C', unstaged, 'add', 'a.txt']);
    spawnSync('git', ['-C', unstaged, '-c', 'user.name=t', '-c', 'user.email=t', 'commit', '-q', '-m', 'start']);
    // Past a pipe's buffer, so git is still writing when Node stops it and exits by signal rather than with 0.
    fs.writeFileSync(path.join(unstaged, 'a.txt'), `x\n${'change\n'.repeat(100_000)}`);
    assert.equal(bashSources('git commit -m x', unstaged, 10), null);
  });

  void it('gives null when only the list of untracked files runs past the limit', () => {
    const listed = path.join(base, 'listed');
    spawnSync('git', ['init', '-q', listed]);
    spawnSync('git', ['-C', listed, '-c', 'user.name=t', '-c', 'user.email=t', 'commit', '-q', '--allow-empty', '-m', 'start']);
    fs.writeFileSync(path.join(listed, 'an-untracked-file-with-a-long-name.txt'), 'x');
    assert.equal(bashSources('git commit -m x', listed, 10), null);
  });

  void it('gives null when an untracked file is larger than it may read', () => {
    const large = path.join(base, 'large');
    spawnSync('git', ['init', '-q', large]);
    spawnSync('git', ['-C', large, '-c', 'user.name=t', '-c', 'user.email=t', 'commit', '-q', '--allow-empty', '-m', 'start']);
    fs.writeFileSync(path.join(large, 'big.bin'), 'x'.repeat(100));
    assert.equal(bashSources('git commit -m x', large, 64), null);
  });

  // root may read a file with no read permission, so this case holds only for another user.
  void it('skips an untracked file it cannot read, which git cannot commit either', { skip: process.getuid?.() === 0 }, () => {
    const locked = path.join(base, 'locked');
    spawnSync('git', ['init', '-q', locked]);
    fs.writeFileSync(path.join(locked, 'secret.txt'), 'x');
    fs.chmodSync(path.join(locked, 'secret.txt'), 0o000);
    fs.writeFileSync(path.join(locked, 'a.txt'), `${GITHUB_TOKEN}\n`);
    spawnSync('git', ['-C', locked, 'add', 'a.txt']);
    const found = where('git commit -m x', locked);
    fs.chmodSync(path.join(locked, 'secret.txt'), 0o600);
    assert.deepEqual(found, ['the commit message', 'the change to a.txt']);
  });

  void it('skips an untracked entry that is no file, such as a nested repository or a dangling link', () => {
    const nested = path.join(base, 'nested');
    spawnSync('git', ['init', '-q', nested]);
    spawnSync('git', ['init', '-q', path.join(nested, 'sub')]);
    fs.symlinkSync(path.join(nested, 'gone'), path.join(nested, 'dangling'));
    fs.writeFileSync(path.join(nested, 'a.txt'), `${GITHUB_TOKEN}\n`);
    spawnSync('git', ['-C', nested, 'add', 'a.txt']);
    assert.deepEqual(where('git commit -m x', nested), ['the commit message', 'the change to a.txt']);
  });

  void it('reads the words of a gh command', () => {
    assert.deepEqual(bashSources('gh pr create --title t --body b', base), [{ where: 'the gh command', text: 'pr create --title t --body b' }]);
  });

  void it('reads nothing from gh secret set or gh variable set, the way a secret reaches a pipeline', () => {
    assert.deepEqual(bashSources('gh secret set A --body b; gh variable set B --body c', base), []);
  });

  void it('reads the file a gh --body-file names, in either form', () => {
    fs.writeFileSync(path.join(base, 'body.md'), 'hello');
    assert.deepEqual(where('gh issue create -F body.md; gh pr edit --body-file=body.md', base), [
      'the gh command', 'the file body.md', 'the gh command', 'the file body.md']);
  });

  void it('reads no file a body option names when it is no file', () => {
    assert.deepEqual(where('gh api -F key=value; gh release create --notes-file', base), ['the gh command', 'the gh command']);
  });

  void it('reads nothing from a runner that runs neither git nor gh', () => {
    assert.deepEqual(bashSources('sudo ls', base), []);
  });
});

void describe('strings', () => {
  void it('gives every string in nested objects and arrays, and nothing else', () => {
    assert.deepEqual(strings({ a: 'x', b: [{ c: 'y' }, 2, null], d: true }), ['x', 'y']);
  });
});

void describe('sources', () => {
  void it('reads every text field of a GitHub tool', () => {
    const files = [{ path: 'a', content: 'c' }];
    assert.deepEqual(sources({ tool_name: 'mcp__github__push_files', tool_input: { message: 'm', files } }), [
      { where: 'the GitHub call', text: 'm\na\nc' }]);
  });

  void it('reads a chat post through each of its tools', () => {
    const post = { tool_input: { text: 'hi' } };
    assert.deepEqual([...sources({ ...post, tool_name: 'mcp__chat__send' }) ?? [],
      ...sources({ ...post, tool_name: 'mcp__chat__upload' }) ?? []].map((s) => s.where), ['the chat post', 'the chat post']);
  });

  void it('reads nothing from a chat read', () => {
    assert.deepEqual(sources({ tool_name: 'mcp__chat__read', tool_input: { text: 'hi' } }), []);
  });

  void it('reads a Bash command from the process folder when the input names none', () => {
    assert.deepEqual(sources({ tool_name: 'Bash', tool_input: { command: 'gh pr view' } }), [{ where: 'the gh command', text: 'pr view' }]);
  });

  void it('reads nothing from a Bash call with no command, or a call with no tool', () => {
    assert.deepEqual([sources({ tool_name: 'Bash' }), sources({})], [[], []]);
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
