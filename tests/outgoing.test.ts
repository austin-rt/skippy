import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { bashOutgoing, outgoing, strings } from '../hooks/outgoing.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-outgoing-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

void describe('bashOutgoing', () => {
  void it('reads a commit with its folder and its message words', () => {
    assert.deepEqual(bashOutgoing('git commit -m "a b"', '/r'), { commits: [{ folder: '/r', message: '-m a b', options: ['-m', 'a b'] }], texts: [] });
  });

  void it("reads the message file a commit's -F or --file names, from the commit's repository", () => {
    fs.writeFileSync(path.join(base, 'message.txt'), 'the message');
    assert.deepEqual(bashOutgoing('git commit -F message.txt; git -C . commit --file=message.txt', base).texts, [
      { where: 'the message file message.txt', text: 'the message' }, { where: 'the message file message.txt', text: 'the message' }]);
  });

  void it('reads nothing from gh secret set or gh variable set, the way a secret reaches a pipeline', () => {
    assert.deepEqual(bashOutgoing('gh secret set A --body b; gh variable set B --body c', base), { commits: [], texts: [] });
  });

  void it('reads the repository git -C names, past a -c and its value', () => {
    assert.equal(bashOutgoing('git -c a=b -C /s commit -m x', '/r').commits[0]?.folder, '/s');
  });

  void it("reads a commit past each of git's global options that take a value", () => {
    for (const option of ['--git-dir x', '--work-tree x', '--namespace x', '--super-prefix x', '--config-env a=B', '--attr-source x']) {
      assert.equal(bashOutgoing(`git ${option} commit -m x`, '/r').commits[0]?.message, '-m x', option);
    }
    assert.equal(bashOutgoing('git --no-pager commit -m x', '/r').commits[0]?.message, '-m x');
  });

  void it('reads a second git -C from the folder the first names', () => {
    assert.equal(bashOutgoing('git -C a -C b commit -m x', '/r').commits[0]?.folder, '/r/a/b');
  });

  void it('reads no commit from a -C with no folder', () => {
    assert.deepEqual(bashOutgoing('git -C', '/r').commits, []);
  });

  void it('reads the repository a cd moved to', () => {
    assert.equal(bashOutgoing('cd repo && git commit -m x', '/w').commits[0]?.folder, '/w/repo');
  });

  void it('reads the folder the line runs in past a cd that only a subshell or a substitution makes', () => {
    assert.deepEqual(['(cd /x && true); git commit -m x', '$(cd /x && pwd) >/dev/null; git commit -m x']
      .map((line) => bashOutgoing(line, '/w').commits[0]?.folder), ['/w', '/w']);
  });

  void it('reads nothing from a git command that commits nothing', () => {
    assert.deepEqual(bashOutgoing('git status', '/r'), { commits: [], texts: [] });
  });

  void it('reads the words of a gh command', () => {
    assert.deepEqual(bashOutgoing('gh pr create --title t --body b', base).texts, [{ where: 'the gh command', text: 'pr create --title t --body b' }]);
  });

  void it('reads the file a gh --body-file names, in either form', () => {
    fs.writeFileSync(path.join(base, 'body.md'), 'hello');
    assert.deepEqual(bashOutgoing('gh issue create -F body.md; gh pr edit --body-file=body.md', base).texts.map((s) => s.text), [
      'issue create -F body.md', 'hello', 'pr edit --body-file=body.md', 'hello']);
  });

  void it('reads no file a body option names when it is no file', () => {
    assert.deepEqual(bashOutgoing('gh api -F key=value; gh release create --notes-file', base).texts.map((s) => s.where), [
      'the gh command', 'the gh command']);
  });

  void it('reads nothing from a runner that runs neither git nor gh', () => {
    assert.deepEqual(bashOutgoing('sudo ls', base), { commits: [], texts: [] });
  });
});

void describe('strings', () => {
  void it('gives every string in nested objects and arrays, and nothing else', () => {
    assert.deepEqual(strings({ a: 'x', b: [{ c: 'y' }, 2, null], d: true }), ['x', 'y']);
  });
});

void describe('outgoing', () => {
  void it('reads every text field of a GitHub tool', () => {
    const files = [{ path: 'a', content: 'c' }];
    assert.deepEqual(outgoing({ tool_name: 'mcp__github__push_files', tool_input: { message: 'm', files } }).texts, [
      { where: 'the GitHub call', text: 'm\na\nc' }]);
  });

  void it('reads a chat post through each of its tools', () => {
    const post = { tool_input: { text: 'hi' } };
    assert.deepEqual([...outgoing({ ...post, tool_name: 'mcp__chat__send' }).texts,
      ...outgoing({ ...post, tool_name: 'mcp__chat__upload' }).texts].map((s) => s.where), ['the chat post', 'the chat post']);
  });

  void it('reads nothing from a chat read', () => {
    assert.deepEqual(outgoing({ tool_name: 'mcp__chat__read', tool_input: { text: 'hi' } }), { commits: [], texts: [] });
  });

  void it('reads a Bash command from the process folder when the input names none', () => {
    assert.deepEqual(outgoing({ tool_name: 'Bash', tool_input: { command: 'git commit -m x' } }).commits[0]?.folder, process.cwd());
  });

  void it('reads nothing from a Bash call with no command, or a call with no tool', () => {
    assert.deepEqual([outgoing({ tool_name: 'Bash' }), outgoing({})], [{ commits: [], texts: [] }, { commits: [], texts: [] }]);
  });
});
