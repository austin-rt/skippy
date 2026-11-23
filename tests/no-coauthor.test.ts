import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { decide, fileText, REASON, strings } from '../hooks/no-coauthor.ts';
import type { HookInput } from '../hooks/lib.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-coauthor-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
const repo = path.join(base, 'api');
fs.mkdirSync(repo);
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-coauthor-out-')));
const files = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-coauthor-files-')));
after(() => {
  for (const folder of [base, outside, files]) fs.rmSync(folder, { recursive: true, force: true });
});

const TRAILER = 'Co-Authored-' + 'By: A <noreply@anthropic.com>';
const bash = (command: string, cwd = repo): HookInput => ({ tool_name: 'Bash', tool_input: { command }, cwd });
const github = (tool: string, toolInput: Record<string, unknown>): HookInput => ({ tool_name: tool, tool_input: toolInput, cwd: repo });
const decision = (data: HookInput): string | undefined => decide(data)?.hookSpecificOutput.permissionDecision;
const messageFile = (name: string, body: string): string => {
  const file = path.join(files, name);
  fs.writeFileSync(file, body);
  return file;
};

void describe('attribution in a message', () => {
  void it('is refused, quoting the line, in a commit and in a GitHub write', () => {
    assert.equal(decide(bash(`git status && git commit -m 'fix\n\n${TRAILER}'`))?.hookSpecificOutput.permissionDecisionReason, REASON('Bash', TRAILER));
    const push = github('mcp__github__push_files', { message: 'fix', files: [{ path: 'a', content: 'x' }, { path: 'b', content: `y\n${TRAILER}` }] });
    assert.equal(decide(push)?.hookSpecificOutput.permissionDecisionReason, REASON('mcp__github__push_files', TRAILER));
  });

  void it('is read however the message arrives', () => {
    const file = messageFile('trailer.txt', `fix\n\n${TRAILER}\n`);
    for (const command of [`git -C /tmp commit -F ${file}`, `gh pr edit 3 --body-file=${file}`, `gh pr create --title t --body '${TRAILER}'`]) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
  });

  void it('is read in a commit behind a runner, a loop keyword, a bash -c string or a substitution', () => {
    for (const command of [`env GIT_AUTHOR_NAME=x git commit -m 'fix\n\n${TRAILER}'`, `time git commit -m '${TRAILER}'`,
      `for f in a; do git commit -m '${TRAILER}'; done`, `echo it's\ngit commit -m "fix ${TRAILER}"`,
      `bash -c "git commit -m 'x\n\n${TRAILER}'"`, `git commit -m "$(cat <<'EOF'\nfix\n\n${TRAILER}\nEOF\n)"`]) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
  });

  void it('is read from a pipe, a heredoc or a file the line writes first', () => {
    for (const command of [`printf 'fix\\n\\n${TRAILER}\\n' | git commit -F -`,
      `cat <<'EOF' | gh pr create --title t --body-file -\nfix\n\n${TRAILER}\nEOF`,
      `cat > not-written-yet.txt <<'EOF'\nfix\n\n${TRAILER}\nEOF\ngit commit -F not-written-yet.txt`,
      `git add -A\ngit commit -F - <<'EOF'\nfix\n\n${TRAILER}\nEOF`]) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
  });

  void it('is read from a message file the line rewrites though the file exists', () => {
    const file = messageFile('plain.txt', 'fix\n');
    const name = path.basename(file);
    for (const command of [`cat > ${file} <<'EOF'\nfix\n\n${TRAILER}\nEOF\ngit commit -F ${file}`,
      `cd ${files} && cat > ./${name} <<'EOF'\nfix\n\n${TRAILER}\nEOF\ngit commit -F ${name}`,
      `printf 'fix\\n\\n${TRAILER}\\n' >${file}; git commit -F ${file}`,
      `cd ${files} && cat > ${name} <<'EOF'\nfix\n\n${TRAILER}\nEOF\ncd sub && git commit -F ../${name}`,
      `printf 'fix\\n\\n${TRAILER}\\n' >${file}; git commit --file= ${file}`]) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
    assert.equal(decision(bash(`echo '${TRAILER}' > other.txt; git commit -F ${file}`)), undefined);
    assert.equal(decision(bash(`grep -rn '${TRAILER}' .; git commit -F missing.txt`)), undefined);
  });
});

void describe('each kind of attribution', () => {
  void it('refuses a Generated with Claude Code line, a co-author of any address, and the Anthropic address alone', () => {
    for (const line of ['Generated with [Claude Code](https://claude.com/claude-code)',
      'Co-Authored-' + 'By: Someone <someone@example.com>',
      'Reviewed-by: Claude <noreply@anthropic.com>']) {
      assert.equal(decision(bash(`git commit -m 'fix\n\n${line}'`)), 'deny', line);
    }
  });

  void it('matches an attribution on its own line, whatever character ends the line before it', () => {
    for (const end of ['\v', '\f', '\x1c', '\x85', '\u{2028}', '\u{2029}', '\r']) {
      assert.equal(decide(bash(`git commit -m 'x${end}${TRAILER}'`))?.hookSpecificOutput.permissionDecisionReason, REASON('Bash', TRAILER), JSON.stringify(end));
    }
    assert.equal(decision(bash("git commit -m 'Co-Authored-By\u{2028}: x'")), undefined);
  });

  void it('quotes the attribution line without the control spaces around it', () => {
    assert.equal(decide(bash(`git commit -m 'x\n\x1f${TRAILER}\x1f'`))?.hookSpecificOutput.permissionDecisionReason, REASON('Bash', TRAILER));
  });

  void it('reads a message file by characters, so a trailer after multibyte text is still read', () => {
    const file = messageFile('multibyte.txt', `${'é'.repeat(15000)}\n${TRAILER}\n`);
    assert.equal(decision(bash(`git commit -F ${file}`)), 'deny');
    const emoji = messageFile('emoji.txt', `${'😀'.repeat(19990)}\n${TRAILER}\n`);
    assert.equal(decision(bash(`git commit -F ${emoji}`)), undefined);
  });

  void it('keeps reading the whole line once a message came from standard input', () => {
    assert.equal(decision(bash(`printf 'fix\\n\\n${TRAILER}\\n' | git commit -F - && git commit -m ok`)), 'deny');
  });

  void it('reads only gh pr create and gh pr edit among gh commands', () => {
    assert.equal(decision(bash(`gh pr list --search '${TRAILER}'`)), undefined);
  });
});

void describe('what runs', () => {
  void it('lets a plain message run', () => {
    assert.equal(decision(bash("git commit -m 'fix the guard'")), undefined);
    assert.equal(decision(github('mcp__github__create_pull_request', { body: 'Ships #1' })), undefined);
  });

  void it('lets text that only names attribution run', () => {
    assert.equal(decision(bash(`git commit -m 'fix'; grep -rn '${TRAILER}' .`)), undefined);
    assert.equal(decision(bash(`echo 'git log shows the commit ${TRAILER}'`)), undefined);
    assert.equal(decision(github('mcp__github__search_code', { query: TRAILER })), undefined);
  });

  void it('checks the GitHub writes and not the reads', () => {
    for (const tool of ['mcp__github__get_file_contents', 'mcp__github__list_commits', 'mcp__github__issue_read', 'mcp__github__pull_request_read']) {
      assert.equal(decision(github(tool, { body: TRAILER })), undefined, tool);
    }
    assert.equal(decision(github('mcp__github__add_issue_comment', { body: TRAILER })), 'deny');
  });

  void it('checks only Bash and GitHub, and only in a workspace', () => {
    assert.equal(decision({ tool_name: 'Write', tool_input: { content: TRAILER }, cwd: repo }), undefined);
    assert.equal(decision({ tool_input: { content: TRAILER }, cwd: repo }), undefined);
    assert.equal(decision(bash(`git commit -m '${TRAILER}'`, outside)), undefined);
    assert.equal(decision(bash(`git commit -m '${TRAILER}'`, base)), 'deny');
  });

  void it('reads standard input as no file, an unreadable file as empty, and at most the first 20,000 bytes', () => {
    assert.equal(fileText('-', files), null);
    assert.equal(fileText('/dev/stdin', files), null);
    assert.equal(fileText('missing.txt', files), '');
    assert.equal(fileText(messageFile('long.txt', 'a'.repeat(30000)), files)?.length, 20000);
  });

  void it('reads a line with no command, a bare cd or a message option with no file as no message', () => {
    for (const command of ['A=1', 'sudo', 'cd', 'git commit -F', `cd; git commit -m 'fix'`]) assert.equal(decision(bash(command)), undefined, command);
    assert.equal(decision(bash(`git --no-pager commit -m '${TRAILER}'`)), 'deny');
    assert.equal(decision(bash(`cd; git commit -m '${TRAILER}'`)), 'deny');
  });

  void it('reads the process folder when the input names none, and a GitHub call with no input as empty', () => {
    const before = process.cwd();
    process.chdir(repo);
    try {
      assert.equal(decision({ tool_name: 'Bash', tool_input: { command: `git commit -m '${TRAILER}'` } }), 'deny');
    } finally {
      process.chdir(before);
    }
    assert.equal(decision({ tool_name: 'mcp__github__add_issue_comment', cwd: repo }), undefined);
  });

  void it('reads a folder given as a message file as empty', () => {
    assert.equal(fileText(files, files), '');
  });

  void it('reads every string in a GitHub tool input, nested ones included', () => {
    assert.deepEqual(strings({ a: 'x', b: [1, { c: 'y' }, null], d: true }), ['x', 'y']);
  });
});
