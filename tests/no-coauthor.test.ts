import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import './scope.ts';
import { decide, fileText } from '../hooks/no-coauthor.ts';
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
const refused = (tool: string, line: string): string =>
  `skippy/hooks/no-coauthor.ts denied this ${tool} call: its message carries AI attribution in the line \`${line}\`. Commits and ` +
  "pull requests carry none. Remove every 'Co-Authored-By' and 'Claude-Session' trailer and 'Generated with Claude Code' " +
  'line and run it again with the plain message. Its source is hooks/no-coauthor.ts in austin-rt/skippy.';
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
    assert.equal(decide(bash(`git status && git commit -m 'fix\n\n${TRAILER}'`))?.hookSpecificOutput.permissionDecisionReason, refused('Bash', TRAILER));
    const push = github('mcp__github__push_files', { message: 'fix', files: [{ path: 'a', content: 'x' }, { path: 'b', content: `y\n${TRAILER}` }] });
    assert.equal(decide(push)?.hookSpecificOutput.permissionDecisionReason, refused('mcp__github__push_files', TRAILER));
  });

  void it('is read however the message arrives', () => {
    const file = messageFile('trailer.txt', `fix\n\n${TRAILER}\n`);
    for (const command of [`git -C /tmp commit -F ${file}`, `gh pr edit 3 --body-file=${file}`, `gh pr create --title t --body '${TRAILER}'`]) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
  });

  void it('reads a message file from the folder git -C names, and from a name that holds =', () => {
    const file = messageFile('only-in-c.txt', `${TRAILER}\n`);
    assert.equal(decision(bash(`git -C ${files} commit -F only-in-c.txt`)), 'deny');
    const equals = messageFile('a=b.txt', `${TRAILER}\n`);
    assert.equal(decision(bash(`git commit --file=${equals}`)), 'deny');
    assert.equal(decision(bash(`git commit -F ${path.basename(file)}`)), undefined);
    fs.mkdirSync(path.join(files, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(files, 'sub', 'nested.txt'), `${TRAILER}\n`);
    assert.equal(decision(bash(`git -C ${files} -C sub commit -F nested.txt`)), 'deny');
    const clean = messageFile('rewritten.txt', 'fix\n');
    assert.equal(decision(bash(`printf '${TRAILER}' > ${clean}; git -C ${files} commit -F rewritten.txt`)), 'deny');
  });

  void it('reads -F attached to its file, or last in a cluster of short options, and not as a value', () => {
    const file = messageFile('cluster.txt', `${TRAILER}\n`);
    for (const command of [`git commit -F${file}`, `git commit -aF ${file}`, `git commit -aF${file}`, `gh pr edit 3 -F${file}`,
      `gh pr create -dF ${file}`, `gh pr create -F=${file}`, `gh pr edit 3 -F=${file}`, `gh pr create -dF=${file}`]) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
    assert.equal(decision(bash(`git commit -F=${file}`)), undefined);
    const equals = messageFile('gh=body.md', `${TRAILER}\n`);
    for (const command of [`gh pr create -F${equals}`, `gh pr create -F=${equals}`]) assert.equal(decision(bash(command)), 'deny', command);
    fs.writeFileSync(path.join(repo, '='), `${TRAILER}\n`);
    assert.equal(decision(bash('gh pr create --title t -F=')), 'deny');
    fs.writeFileSync(path.join(repo, 'q'), `${TRAILER}\n`);
    assert.equal(decision(bash('gh pr create -F=q')), 'deny');
    fs.writeFileSync(path.join(repo, 'g'), 'fix\n');
    assert.equal(decision(bash(`printf '${TRAILER}' > g; gh pr create -F=g`)), 'deny');
    assert.equal(decision(bash(`printf '${TRAILER}' > g; gh pr create -aF g`)), undefined);
    for (const letter of ['m', 'C', 'c', 't', 'S', 'u']) assert.equal(decision(bash(`git commit -${letter}F ${file}`)), undefined, letter);
    assert.equal(decision(bash(`git commit -m ${file}`)), undefined);
    fs.writeFileSync(path.join(repo, 'oo'), `${TRAILER}\n`);
    assert.equal(decision(bash("git commit -m 'Add Foo'")), undefined);
    const clean = messageFile('cluster-rewritten.txt', 'fix\n');
    assert.equal(decision(bash(`printf '${TRAILER}' > ${clean}; git commit -aF ${clean}`)), 'deny');
    for (const letter of ['a', 'B', 'b', 'H', 'l', 'm', 'p', 'r', 'R', 'T', 't']) {
      assert.equal(decision(bash(`gh pr create -${letter}F ${file}`)), undefined, letter);
    }
  });

  void it("reads past each of git's global options that take a value", () => {
    for (const option of ['-C x', '-c user.name=x', '--git-dir x', '--work-tree x', '--namespace x', '--super-prefix x', '--config-env a=B',
      '--attr-source x']) {
      assert.equal(decision(bash(`git ${option} commit -m '${TRAILER}'`)), 'deny', option);
    }
  });

  void it('reads a message file from the folder the commit runs in, past a cd that only moves a subshell', () => {
    fs.writeFileSync(path.join(repo, 'subshell.txt'), `${TRAILER}\n`);
    assert.equal(decision(bash(`(cd ${outside} && true); git commit -F subshell.txt`)), 'deny');
  });

  void it('is read in a commit behind a runner, a loop keyword, a bash -c string or a substitution', () => {
    for (const command of [`env GIT_AUTHOR_NAME=x git commit -m 'fix\n\n${TRAILER}'`, `time git commit -m '${TRAILER}'`,
      `env X=1 gh pr create --body '${TRAILER}'`, `/usr/bin/git commit -m '${TRAILER}'`,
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
      `cat <<'EOF' >|${file}\nfix\n\n${TRAILER}\nEOF\ngit commit -F ${file}`,
      `cat <<'EOF' &>${file}\nfix\n\n${TRAILER}\nEOF\ngit commit -F ${file}`,
      `cd ${files} && cat > ${name} <<'EOF'\nfix\n\n${TRAILER}\nEOF\ncd sub && git commit -F ../${name}`,
      `printf 'fix\\n\\n${TRAILER}\\n' >${file}; git commit --file= ${file}`]) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
    assert.equal(decision(bash(`printf '${TRAILER}\\n' >>${file}; git commit -F ${file}`)), 'deny');
    assert.equal(decision(bash(`echo '${TRAILER}' > other.txt; git commit -F ${file}`)), undefined);
    assert.equal(decision(bash(`grep -rn '${TRAILER}' .; git commit -F missing.txt`)), undefined);
  });
});

void describe('each kind of attribution', () => {
  void it('refuses a Claude-Session trailer', () => {
    assert.equal(decision(bash("git commit -m 'fix\n\nClaude-Session: abc'")), 'deny');
  });

  void it('refuses a link to a Claude session', () => {
    assert.equal(decision(bash("gh pr create --title t --body 'fix\n\nhttps://claude.ai/code/session_1'")), 'deny');
  });

  void it('refuses a Generated with Claude Code line, a co-author of any address, and the Anthropic address alone', () => {
    for (const line of ['Generated with [Claude Code](https://claude.com/claude-code)',
      'Co-Authored-' + 'By: Someone <someone@example.com>',
      'Reviewed-by: Claude <noreply@anthropic.com>']) {
      assert.equal(decision(bash(`git commit -m 'fix\n\n${line}'`)), 'deny', line);
    }
  });

  void it('matches an attribution on its own line, whatever character ends the line before it', () => {
    for (const end of ['\v', '\f', '\x1c', '\x1d', '\x1e', '\x85', '\u{2028}', '\u{2029}', '\r']) {
      assert.equal(decide(bash(`git commit -m 'x${end}${TRAILER}'`))?.hookSpecificOutput.permissionDecisionReason, refused('Bash', TRAILER), JSON.stringify(end));
    }
    assert.equal(decision(bash("git commit -m 'Co-Authored-By\u{2028}: x'")), undefined);
  });

  void it('quotes the attribution line without the spaces around it', () => {
    assert.equal(decide(bash(`git commit -m 'x\n\x1f${TRAILER}\x1f'`))?.hookSpecificOutput.permissionDecisionReason, refused('Bash', TRAILER));
    assert.equal(decide(bash(`git commit -m 'x\n \t${TRAILER}  '`))?.hookSpecificOutput.permissionDecisionReason, refused('Bash', TRAILER));
  });

  void it('reads a co-author trailer with spaces before its colon, and a byte order mark there as no space', () => {
    assert.equal(decision(bash("git commit -m 'Co-Authored-By : x'")), 'deny');
    assert.equal(decision(bash("git commit -m 'Co-Authored-By\x1f: x'")), 'deny');
    assert.equal(decision(bash("git commit -m 'Co-Authored-By\u{feff}: x'")), undefined);
  });

  void it('reads Generated with Claude with or without its link, and the dotted and dotless i as i', () => {
    for (const line of ['Generated with Claude Code', 'Generated w\u{131}th Claude Code', 'GENERATED W\u{130}TH CLAUDE CODE',
      'Reviewed-by: noreply@anthrop\u{131}c.com', 'Reviewed-by: noreply@anthrop\u{130}c.com']) {
      assert.equal(decision(bash(`git commit -m 'fix\n\n${line}'`)), 'deny', line);
    }
  });

  void it('reads a message file by characters, so a trailer after multibyte text is still read', () => {
    const file = messageFile('multibyte.txt', `${'é'.repeat(15000)}\n${TRAILER}\n`);
    assert.equal(decision(bash(`git commit -F ${file}`)), 'deny');
    const emoji = messageFile('emoji.txt', `${'😀'.repeat(15001)}\n${TRAILER}\n`);
    assert.equal(decision(bash(`git commit -F ${emoji}`)), 'deny');
  });

  void it('reads a message file from its first byte, and quotes a line with no newline after it as it is', () => {
    const file = messageFile('bare.txt', 'Co-Authored-By: x');
    assert.equal(decide(bash(`git commit -F ${file}`))?.hookSpecificOutput.permissionDecisionReason, refused('Bash', 'Co-Authored-By: x'));
  });

  void it('reads the start of a message file too large to read whole', () => {
    const file = messageFile('huge.txt', `${TRAILER}\n`);
    fs.truncateSync(file, 600 * 1024 * 1024);
    assert.equal(decision(bash(`git commit -F ${file}`)), 'deny');
  });

  void it('reads a CRLF in a message file as one character and a byte that is not UTF-8 as none', () => {
    const crlf = messageFile('crlf.txt', `${'a\r\n'.repeat(8000)}${TRAILER}\n`);
    assert.equal(decision(bash(`git commit -F ${crlf}`)), 'deny');
    const invalid = path.join(files, 'invalid.txt');
    fs.writeFileSync(invalid, Buffer.concat([Buffer.alloc(100, 0xff), Buffer.from(`${'x'.repeat(19900)}\n${TRAILER}\n`)]));
    assert.equal(decision(bash(`git commit -F ${invalid}`)), 'deny');
    const kept = messageFile('replacement.txt', `${'\u{FFFD}'.repeat(100)}${'x'.repeat(19899)}\n${TRAILER}\n`);
    assert.equal(decision(bash(`git commit -F ${kept}`)), undefined);
    const quoted = messageFile('replacement-line.txt', `Co-Authored-By: x\u{FFFD}y`);
    assert.equal(decide(bash(`git commit -F ${quoted}`))?.hookSpecificOutput.permissionDecisionReason, refused('Bash', 'Co-Authored-By: x\u{FFFD}y'));
    for (const line of ['Co-Authored-By: Jos\u{e9}\u{FFFD}', '\u{FFFD}Co-Authored-By: x', 'Co-Authored-By: \u{FFE5}\u{5FFD}\u{FFFC}']) {
      const file = messageFile('replacement-each.txt', line);
      assert.equal(decide(bash(`git commit -F ${file}`))?.hookSpecificOutput.permissionDecisionReason, refused('Bash', line), line);
    }
  });

  void it('keeps reading the whole line once a message came from standard input', () => {
    assert.equal(decision(bash(`printf 'fix\\n\\n${TRAILER}\\n' | git commit -F - && git commit -m ok`)), 'deny');
  });

  void it('reads only gh pr create and gh pr edit among gh commands, and only commit among git commands', () => {
    assert.equal(decision(bash(`gh pr list --search '${TRAILER}'`)), undefined);
    assert.equal(decision(bash("git log --grep='Co-Authored-By: x'")), undefined);
    assert.equal(decision(bash(`echo pr create '${TRAILER}'`)), undefined);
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

  void it('is refused from a session folder outside a workspace when the command changes into one', () => {
    assert.equal(decision(bash(`cd ${repo} && git commit -m '${TRAILER}'`, outside)), 'deny');
  });

  void it('reads standard input as no file, a missing, unreadable or special file as empty, and at most 20,000 characters', () => {
    assert.equal(fileText('-', files), null);
    assert.equal(fileText('/dev/stdin', files), null);
    assert.equal(fileText('missing.txt', files), '');
    assert.equal(fileText('/dev/zero', files), '');
    const locked = messageFile('locked.txt', TRAILER);
    fs.chmodSync(locked, 0o000);
    assert.equal(fileText(locked, files), '');
    assert.equal(fileText(messageFile('long.txt', 'a'.repeat(30000)), files)?.length, 20000);
  });

  void it('reads a line with no command, a bare cd or a message option with no file as no message', () => {
    for (const command of ['A=1', 'sudo', 'cd', 'git commit -F', 'git commit --file', `cd; git commit -m 'fix'`, 'git -C']) {
      assert.equal(decision(bash(command)), undefined, command);
    }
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
});
