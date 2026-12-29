import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import './scope.ts';
import { configure, settings } from '../hooks/lib.ts';
import { chatPost, bashOutgoing, outgoing, strings } from '../hooks/outgoing.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-outgoing-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

void describe('bashOutgoing', () => {
  void it('reads a commit with its folder and its message words', () => {
    assert.deepEqual(bashOutgoing('git commit -m "a b"', '/r'), { commits: [{ folder: '/r', message: '-m a b', options: ['-m', 'a b'], staged: true, elsewhere: false }], texts: [] });
  });

  void it('marks a commit that --git-dir, --work-tree or GIT_DIR points at another repository, which takes more than the index', () => {
    const marks = (command: string): [boolean, boolean][] => bashOutgoing(command, '/r').commits.map((c) => [c.elsewhere, c.staged]);
    assert.deepEqual(['git --git-dir=/o/.git commit -m x', 'git --git-dir /o/.git commit -m x', 'git --work-tree=/o commit -m x',
      'GIT_DIR=/o/.git git commit -m x', 'export GIT_WORK_TREE=/o; git commit -m x', 'export "GIT_DIR=/o/.git"; git commit -m x',
      "env 'GIT_DIR=/o/.git' git commit -m x", 'bash -c "GIT_DIR=/o/.git git commit -m x"', "sh -c 'export GIT_DIR=/o/.git; git commit -m x'",
      'eval "GIT_DIR=/o/.git git commit -m x"', "bash <<'EOF'\nGIT_DIR=/o/.git git commit -m x\nEOF",
      'git commit -m "docs: unset GIT_DIR= first"', 'export GIT_DIR+=/o/.git; git commit -m x',
      'export GIT_D\\IR=/o/.git; git commit -m x', 'export "GIT_"DIR=/o/.git; git commit -m x', "env GIT_'DIR'=/o/.git git commit -m x",
      'read GIT_DIR <<< /o/.git; export GIT_DIR; git commit -m x', 'printf -v GIT_DIR %s /o/.git; export GIT_DIR; git commit -m x',
      'for GIT_DIR in /o/.git; do export GIT_DIR; git commit -m x; done', 'v=GIT_WORK_TREE; export $v=/o; git commit -m x',
      'export GIT_\\\nDIR=/o/.git; git commit -m x', "export GIT_$''DIR=/o/.git; git commit -m x",
      "export $x$'GIT_DIR'=/o/.git; git commit -m x", "export $x'GIT_DIR'=/o/.git; git commit -m x",
      'GIT_INDEX_FILE=/o/i git commit -m x'].map(marks).flat(),
    Array(25).fill([true, false]));
    assert.deepEqual(marks('git -C /o commit -m x'), [[false, true]]);
  });

  void it('gives the message file of a commit pointed elsewhere no folder, so it is scanned wherever it lands', () => {
    fs.writeFileSync(path.join(base, 'pointed.txt'), 'the message');
    assert.deepEqual(bashOutgoing('git --git-dir=/o/.git commit -F pointed.txt', base).texts, [
      { where: 'the message file pointed.txt', text: 'the message' }]);
  });

  void it('takes a commit as one of the index only when no option, path or earlier command takes more', () => {
    const staged = (command: string): boolean[] => bashOutgoing(command, '/r').commits.map((c) => c.staged);
    assert.deepEqual(['git commit --amend --no-edit', "git commit -F - <<'EOF'\nx\nEOF", 'git log -1; git commit -m x',
      'git diff --cached && git show HEAD && git rev-parse HEAD && git status && git commit -m x', 'git commit -m x > out.log 2> err.log',
      'git commit -m x >out.log', 'git commit -m x &> out.log', 'git commit -m x < in.txt', 'cd /r && echo x && ls && git commit -m x', '[ -n x ] && [[ -n x ]] && git commit -m x',
      'git commit -F - <<< "the message"'].map(staged), Array(11).fill([true]));
    assert.deepEqual(['git commit -a -m x', 'git commit --all -m x', 'git commit --include -m x f', 'git commit -i -m x f',
      'git commit -o -m x f', 'git commit --only -m x f', 'git commit -p', 'git commit --patch', 'git commit --interactive',
      'git commit --pathspec-from-file=f -m x', 'git commit -m x f', 'git commit -m x -- f', 'git -C r add f; git -C s commit -m x',
      'git stash && git commit -m x', 'sh stage.sh && git commit -m x', 'make stage; git commit -m x',
      'git commit -m x >out.log f', 'git commit -m x 2> err.log f'].map(staged).flat(), Array<boolean>(18).fill(false));
  });

  void it("reads the message file a commit's -F or --file names, from the commit's repository", () => {
    fs.writeFileSync(path.join(base, 'message.txt'), 'the message');
    assert.deepEqual(bashOutgoing('git commit -F message.txt; git -C . commit --file=message.txt', base).texts, [
      { where: 'the message file message.txt', text: 'the message', folder: base },
      { where: 'the message file message.txt', text: 'the message', folder: base }]);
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

  void it('reads no chat post when the settings name no chat', () => {
    const { chatPosts } = settings;
    configure({ chatPosts: null });
    assert.equal(chatPost('mcp__chat__send'), false);
    configure({ chatPosts });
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
