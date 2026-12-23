import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it, mock } from 'node:test';
import { decide as runAll } from '../hooks/run.ts';
import { decide, reason } from '../hooks/vault-by-id.ts';
import { serenaState, type HookInput } from '../hooks/lib.ts';

const REASON = reason();
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-vault-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-vault-out-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const ID = '00000003-0000-4000-8000-000000000000';
const LISTING = "bw list items --search a | jq -r '.[]|[.id,.name]|@tsv'";
const SEARCH = 'bw list items --search x';
const FIRST_CASE = 'def secret(q):\n    return json.loads(subprocess.check_output(["bw","list","items","--search",q]))[0]["login"]["password"]';

const bash = (command: string, cwd = base): HookInput => ({ tool_name: 'Bash', tool_input: { command }, cwd });
const tool = (name: string, input: Record<string, unknown>, cwd = base): HookInput => ({ tool_name: name, tool_input: input, cwd });
const decision = (data: HookInput): string | undefined => decide(data)?.hookSpecificOutput.permissionDecision;

// A reviewed script that reads the vault, the search it holds, and that search changed.
const TRACKED_SCRIPT = 'scripts/set-secrets.sh';
const SCRIPT_SEARCH = 'bw list items --search "$1"';
const CHANGED_SEARCH = 'bw list items --search "$2"';
const SECOND_CASE = 'T=$(bw list items --search "Desk API access token" | jq -r \'.[0].login.password\')';

/** A git checkout whose origin is the repository named, with each file given committed holding the content given. */
function checkout(owner: string, repository: string, tracked: string[] = [], content = 'a\n'): string {
  const folder = fs.mkdtempSync(path.join(base, 'checkout-'));
  const git = (...args: string[]): void => {
    spawnSync('git', ['-C', folder, '-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args]);
  };
  git('init', '-q');
  git('remote', 'add', 'origin', `git@github.com:${owner}/${repository}.git`);
  for (const file of tracked) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), content);
  }
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'start');
  return folder;
}

/** Each call with whether it must be refused. */
function expect(cases: [HookInput, boolean][]): void {
  const wrong = cases.filter(([data, refused]) => (decision(data) === 'deny') !== refused);
  assert.deepEqual(wrong.map(([data]) => data.tool_input), []);
}

void describe('the two searches that read the wrong item, through run.ts', () => {
  void it("refuses a search whose first result's password is taken", () => {
    assert.equal(runAll(bash(SECOND_CASE))?.hookSpecificOutput.permissionDecisionReason, REASON);
  });

  void it('refuses each case as a script written by a heredoc, Write, a Codex patch and Serena', () => {
    const scripts: [file: string, code: string][] = [['common.py', `import json, subprocess\n${FIRST_CASE}`], ['probe.sh', SECOND_CASE]];
    for (const [file, code] of scripts) {
      const calls: HookInput[] = [
        bash(`cat > ${file} <<'EOF'\n${code}\nEOF`),
        tool('Write', { file_path: path.join(outside, file), content: code }),
        tool('apply_patch', { command: `*** Begin Patch\n*** Add File: ${file}\n${code.split('\n').map((line) => `+${line}`).join('\n')}\n*** End Patch` }),
        { ...tool('mcp__serena__create_text_file', { relative_path: file, content: code }), session_id: 'vault-by-id-unset' },
      ];
      for (const call of calls) assert.equal(runAll(call)?.hookSpecificOutput.permissionDecisionReason, REASON, JSON.stringify(call.tool_input));
    }
  });
});

void describe('a search in Bash', () => {
  void it('is refused alone, with a filter that takes a result, captured, piped on, or behind options', () => {
    expect([
      [bash('bw list items'), true],
      [bash(`${SEARCH} | jq '.[0].id'`), true],
      [bash(`${SEARCH} | jq '.[]|select(.name=="x")'`), true],
      [bash(`ID=$(${LISTING})`), true],
      [bash(`ID=\`${LISTING}\``), true],
      [bash(`echo "$(${LISTING})"`), true],
      [bash(`ID=$(true; ${LISTING}; )`), true],
      [bash(`ID=\`true; ${LISTING};\``), true],
      [bash(`${LISTING} | head -1`), true],
      [bash(`${LISTING} > ids.tsv`), true],
      [bash('bw list items --search "$(bw list items >&2)" | jq -r \'.[]|[.id,.name]|@tsv\''), true],
      [bash('bw \\\n  list items --search a'), true],
      [bash('bw --session abc list items --search x'), true],
      [bash('2> /dev/null bw list items'), true],
      [bash('bw < /dev/null list items'), true],
      [bash(`bash -c "${SEARCH}"`), true],
      [bash(`eval '${SEARCH}'`), true],
      [bash(`BW_SESSION=$(cat f) ${LISTING}`), true],
    ]);
  });

  void it('runs in the listing form, alone or as a whole command of the line', () => {
    expect([
      [bash(LISTING), false],
      [bash('bw list items --url app.example.com | jq -r ".[]|[.id,.name]|@tsv"'), false],
      [bash('bw list items --search=a 2>/dev/null | jq -r \' .[] | [ .id , .name ] | @tsv \''), false],
      [bash(`bw sync && ${LISTING}; echo done`), false],
      [bash(`for s in a b; do bw list items --search "$s" | jq -r '.[]|[.id,.name]|@tsv'; done`), false],
      [bash(`if true; then ${LISTING}; fi`), false],
      [bash(`case "$x" in a|b) ${LISTING} ;; esac`), false],
      [bash(`case "$x" in (a) ${LISTING} ;; esac`), false],
      [bash(`export BW_SESSION=$(bw unlock --raw)\n${LISTING}`), false],
      [bash(`d=$(pwd); ${LISTING}`), false],
      [bash(`echo "$(date)" | tee log.txt; ${LISTING}`), false],
      [bash('bw list items --search a \\\n  | jq -r \'.[]|[.id,.name]|@tsv\''), false],
      [bash(`bash <<'EOF'\n${LISTING}\nEOF`), false],
    ]);
  });

  void it('runs in the listing form when a comment ends its line, or a comment line above it holds a quote', () => {
    expect([
      [bash(`${LISTING} # ids`), false],
      [bash(`# find Stripe's items\n${LISTING}`), false],
    ]);
  });

  void it('is refused where a backslash joins the next line, in a heredoc opener, a heredoc body or after a comment', () => {
    expect([
      [bash('echo a\\\n# ; bw list items --search x'), true],
      [bash("bash <<'EOF'\nbw \\\nlist items --search x\nEOF"), true],
      [bash('cat <<EOF \\\n; bw list items --search x\nbody\nEOF'), true],
    ]);
  });

  void it('is refused in a here-string fed or piped to a shell, apart from its operator or joined to it', () => {
    expect([
      [bash(`bash <<< '${SEARCH}'`), true],
      [bash(`zsh <<<"${SEARCH}"`), true],
      [bash(`cat <<<'${SEARCH}' | bash`), true],
    ]);
  });

  void it('runs where a here-string that names the search goes to a program that runs nothing', () => {
    expect([[bash(`grep bw <<<'${SEARCH}'`), false]]);
  });

  void it('runs a listing split with a backslash inside a heredoc fed to a shell', () => {
    expect([[bash("bash <<'EOF'\nbw list items --search x \\\n| jq -r '.[]|[.id,.name]|@tsv'\nEOF"), false]]);
  });

  void it('runs a listing in a heredoc fed to a shell, with a comment that holds a quote above it', () => {
    expect([[bash(`bash <<'EOF'\n# find Stripe's items\n${LISTING}\nEOF`), false]]);
  });

  void it('is refused in a heredoc fed to a shell, with a comment that holds a quote above it', () => {
    expect([[bash(`bash <<'EOF'\n# find Stripe's items\n${SEARCH} | jq '.[0].id'\nEOF`), true]]);
  });
});

void describe('a read by name in Bash', () => {
  void it('is refused for a name, a short id or a variable set to a name in the line', () => {
    expect([
      [bash('bw get password "dev: desk app administrator"'), true],
      [bash('bw get item 00000001'), true],
      [bash('N="a name"; bw get item "$N"'), true],
      [bash('bw get notes -- "a name"'), true],
      [bash('bw 2>/dev/null get password "a name"'), true],
      [bash('bw < /dev/null get password "a name"'), true],
    ]);
  });

  void it('runs by full id, by a variable it cannot see, and for what is not an item', () => {
    expect([
      [bash(`bw get item ${ID}`), false],
      [bash(`bw get item ${ID} 2>/dev/null`), false],
      [bash(`bw get item < /dev/null ${ID}`), false],
      [bash('bw get item "$ID"'), false],
      [bash('bw get template item'), false],
      [bash(`bw get attachment x --itemid ${ID}`), false],
      [bash('bw get item'), false],
      [bash('bw status'), false],
      [bash('bw sync'), false],
      [bash('bw list folders'), false],
      [bash('env FOO=1'), false],
    ]);
  });
});

void describe('a search in code', () => {
  void it('is refused in code an interpreter runs, and in a script a command writes', () => {
    expect([
      [bash(`python3 -c 'import subprocess; subprocess.run(["bw", "list", "items"])'`), true],
      [bash(`node <<'EOF'\nrequire('child_process').execSync('${SEARCH}')\nEOF`), true],
      [bash(`python3 -I -c 'import os; os.system("${SEARCH}")'`), true],
      [bash(`python3.12 -c 'import os; os.system("bw list --search x items")'`), true],
      [bash(`awk 'BEGIN { system("bw --session=s list items") }'`), true],
      [bash(`tee probe.ts <<'EOF'\nexecSync('${SEARCH}')\nEOF`), true],
      [bash(`echo 'T=$(${SEARCH} | jq -r .[0].login.password)' > probe.sh`), true],
      [bash(`printf 'set -e\\n${SEARCH}\\n' > probe.sh`), true],
      [bash(`cat > probe.sh <<< '${SEARCH}'`), true],
      [bash(`tee <<<'${SEARCH}' probe.sh`), true],
      [bash('cat > probe.py <<\'EOF\'\nsubprocess.check_output([\n    "bw",\n    "list",\n    "items",\n])\nEOF'), true],
    ]);
  });

  void it('is refused up to each reach limit between bw, list and items, and not past it', () => {
    const code = (words: string): HookInput => bash(`python3 -c 'run("${words}")'`);
    expect([
      [code('bw a b c d e f g list items'), true],
      [code('bw a b c d e f g h list items'), false],
      [code('bw list a b c items'), true],
      [code('bw list a b c d items'), false],
    ]);
  });

  void it('runs where the words only mention it: a comment, a commit, prose, a grep, or code that does not search', () => {
    expect([
      [bash(`gh issue comment 5 --body "${SEARCH}"`), false],
      [bash(`git commit -m "Stop running ${SEARCH}"`), false],
      [bash(`cat > notes.md <<'EOF'\n${SEARCH}\nEOF`), false],
      [bash(`grep -rn "${SEARCH}" . > hits.json`), false],
      [bash(`echo '${SEARCH}' > /dev/null`), false],
      [bash(`echo '${SEARCH}' > notes.txt`), false],
      [bash('env > env.json'), false],
      [bash(`cat <<'EOF'\n${SEARCH}\nEOF`), false],
      [bash(`cat > probe.ts <<'EOF'\nconsole.log(1)\nEOF`), false],
      [bash("python3 -c 'print(1)'"), false],
      [bash(`node -e 'console.log("bw", "is the vault cli")'`), false],
      [bash(`node -e 'console.log("bw is the vault cli, and a list of its commands names items")'`), false],
      [bash(`node -e 'console.log("bw is the vault cli this team signs in to for its work, and these are list items")'`), false],
    ]);
  });
});

void describe('a script a command writes or runs, read over the whole line', () => {
  const devTools = checkout('acme', 'tools', [TRACKED_SCRIPT]);
  const reviewed = checkout('acme', 'tools', [TRACKED_SCRIPT], SCRIPT_SEARCH);
  const body = `<<'EOF'\n${SEARCH}\nEOF`;

  void it('is refused when another command on the line writes the text to a file', () => {
    expect([[bash(`cat ${body.replace('\n', ' | tee common.py\n')}`), true]]);
  });

  void it('is refused when a group around the command writes it to a file', () => {
    expect([[bash(`{ cat ${body}\n} > common.py`), true]]);
  });

  void it('is refused when tee passes the text on to a shell or a script, whatever prose it writes', () => {
    expect([
      [bash(`tee notes.md ${body.replace('\n', ' | bash\n')}`), true],
      [bash(`tee notes.md <<<'${SEARCH}' | cat > probe.sh`), true],
    ]);
  });

  void it('is refused when a shell or a code runner is on the line, whatever it is given', () => {
    expect([
      [bash(`cat ${body.replace('\n', ' | bash\n')}`), true],
      [bash(`cat ${body.replace('\n', ' | python3\n')}`), true],
      [bash(`cat ${body.replace('\n', ' | python3.12\n')}`), true],
      [bash(`cat ${body.replace('\n', ' | node\n')}`), true],
      [bash(`echo '${SEARCH}' | bash`), true],
      [bash(`echo '${SEARCH}' && python3 build.py`), true],
    ]);
  });

  void it('is refused when the command writes to a target behind a descriptor or after sudo', () => {
    expect([
      [bash(`cat 1> probe.sh ${body}`), true],
      [bash(`sudo tee probe.sh ${body}`), true],
    ]);
  });

  void it('runs when the file it writes is one git tracks in an acme checkout that already holds a search', () => {
    expect([[bash(`cat > ${TRACKED_SCRIPT} ${body}`, reviewed), false]]);
  });

  void it('is refused when the file it writes is one git tracks in an acme checkout that holds no search', () => {
    expect([[bash(`cat > ${TRACKED_SCRIPT} ${body}`, devTools), true]]);
  });

  void it('runs when the text goes to the terminal, to prose, or to a command that writes no file of its own', () => {
    expect([
      [bash(`cat ${body}`), false],
      [bash(`gh issue comment 5 --body-file - ${body}`), false],
      [bash(`cat ${body.replace('\n', ' | tee notes.md\n')}`), false],
      [bash(`cat ${body.replace('\n', ' | sudo tee notes.md\n')}`), false],
      [bash(`tee notes.md ${body}`), false],
      [bash(`tee notes.md <<<'${SEARCH}'`), false],
      [bash(`tee notes.md 0<<< '${SEARCH}'`), false],
      [bash(`cat > notes.md ${body}\npython3 build.py`), false],
      [bash(`cat > notes.md ${body}\necho ok > run.sh`), false],
      [bash(`gh issue comment 5 --body-file - ${body.replace('\n', ' | tee response.json\n')}`), false],
      [bash('echo ok | bash'), false],
    ]);
  });
});

void describe('a script a file tool writes', () => {
  const content = `import json, subprocess\n${FIRST_CASE}`;
  const devTools = checkout('acme', 'tools', [TRACKED_SCRIPT]);
  const reviewed = checkout('acme', 'tools', [TRACKED_SCRIPT], SCRIPT_SEARCH);
  const unlisted = checkout('someone', 'tools', [TRACKED_SCRIPT], SCRIPT_SEARCH);
  const workspace = checkout('acme', 'workspace', ['plugin/tests/x.test.ts'], FIRST_CASE);
  // A worktree of the workspace checkout, as an engineer's session works in.
  const worktree = path.join(base, `worktree-${String(Math.random()).slice(2, 8)}`);
  spawnSync('git', ['-C', workspace, 'worktree', 'add', '-q', worktree]);

  void it('runs on a file git tracks in an acme checkout or a worktree of one where the text replaced held a search', () => {
    expect([
      [tool('Edit', { file_path: path.join(devTools, TRACKED_SCRIPT), old_string: SCRIPT_SEARCH, new_string: CHANGED_SEARCH }), false],
      [tool('Write', { file_path: path.join(reviewed, TRACKED_SCRIPT), content: CHANGED_SEARCH }), false],
      [tool('MultiEdit', { file_path: path.join(devTools, TRACKED_SCRIPT), edits: [{ old_string: 'a', new_string: 'b' }, { old_string: SCRIPT_SEARCH, new_string: CHANGED_SEARCH }] }), false],
      [tool('Edit', { file_path: path.join(worktree, 'plugin', 'tests', 'x.test.ts'), old_string: FIRST_CASE, new_string: `${FIRST_CASE}\n` }), false],
      [tool('Write', { file_path: path.join(worktree, 'plugin', 'tests', 'x.test.ts'), content }), false],
    ]);
  });

  void it('is refused on a file in an acme checkout that git does not track, where the text replaced held a search', () => {
    const untracked = path.join(devTools, 'scripts', 'untracked.sh');
    fs.writeFileSync(untracked, SCRIPT_SEARCH);
    expect([
      [tool('Write', { file_path: untracked, content: CHANGED_SEARCH }), true],
      [tool('Edit', { file_path: untracked, old_string: SCRIPT_SEARCH, new_string: CHANGED_SEARCH }), true],
    ]);
  });

  void it('is refused on a file git tracks in an acme checkout where the text replaced held no search', () => {
    expect([
      [tool('Edit', { file_path: path.join(reviewed, TRACKED_SCRIPT), old_string: 'a', new_string: SCRIPT_SEARCH }), true],
      [tool('Write', { file_path: path.join(devTools, TRACKED_SCRIPT), content: SCRIPT_SEARCH }), true],
      [tool('MultiEdit', { file_path: path.join(reviewed, TRACKED_SCRIPT), edits: [{ old_string: 'a', new_string: SCRIPT_SEARCH }] }), true],
    ]);
  });

  void it('is refused on a new or untracked file, in an acme checkout or out of one, and on a tracked file of another owner', () => {
    expect([
      [tool('Write', { file_path: path.join(devTools, 'dev-box', 'probe.sh'), content: SCRIPT_SEARCH }), true],
      [tool('Edit', { file_path: path.join(devTools, 'dev-box', 'probe.sh'), old_string: 'a', new_string: SCRIPT_SEARCH }), true],
      [tool('MultiEdit', { file_path: path.join(devTools, 'probe.py'), edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'pass', new_string: FIRST_CASE }, 'x'] }), true],
      [tool('Write', { file_path: path.join(devTools, 'new', 'probe.py'), content }), true],
      [tool('Write', { file_path: path.join(worktree, 'plugin', 'hooks', 'probe.ts'), content }), true],
      [tool('Write', { file_path: path.join(worktree, 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(outside, 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(outside, 'new', 'common.py'), content }), true],
      [tool('Edit', { file_path: path.join(outside, 'new', 'common.sh'), old_string: SCRIPT_SEARCH, new_string: CHANGED_SEARCH }), true],
      [tool('Write', { file_path: path.join(unlisted, TRACKED_SCRIPT), content: CHANGED_SEARCH }), true],
    ]);
  });

  void it('runs as prose, or without the search', () => {
    expect([
      [tool('Write', { file_path: path.join(devTools, 'notes.md'), content }), false],
      [tool('Edit', { file_path: path.join(devTools, 'notes.md'), old_string: 'a', new_string: FIRST_CASE }), false],
      [tool('Write', { file_path: path.join(outside, 'probe.py'), content: 'print(1)' }), false],
    ]);
  });
});

void describe('a new script that holds the listing form', () => {
  const file = path.join(outside, 'list.sh');
  const patch = (code: string): HookInput =>
    tool('apply_patch', { command: `*** Begin Patch\n*** Add File: ${file}\n${code.replace(/^/gmu, '+')}\n*** End Patch` });
  const heredoc = (code: string): HookInput => bash(`cat > ${file} <<'EOF'\n${code}\nEOF`);
  const QUOTED_COMMENT = "# it doesn't print a secret";

  void it('runs through Write and a Codex patch', () => {
    expect([
      [tool('Write', { file_path: file, content: LISTING }), false],
      [patch(LISTING), false],
    ]);
  });

  void it('is refused through Write and a Codex patch when the listing is captured', () => {
    expect([
      [tool('Write', { file_path: file, content: `ID=$(${LISTING})` }), true],
      [patch(`ID=$(${LISTING})`), true],
    ]);
  });

  void it('runs through Write, a Codex patch and a heredoc below a comment that holds a quote', () => {
    const code = `${QUOTED_COMMENT}\n${LISTING}`;
    expect([
      [tool('Write', { file_path: file, content: code }), false],
      [patch(code), false],
      [heredoc(code), false],
    ]);
  });

  void it('is refused below a comment that holds a quote when the listing is captured or the search is no listing', () => {
    const captured = `${QUOTED_COMMENT}\nID=$(${LISTING})`;
    const search = `${QUOTED_COMMENT}\nbw list items --search a`;
    expect([
      [tool('Write', { file_path: file, content: captured }), true],
      [patch(captured), true],
      [heredoc(captured), true],
      [tool('Write', { file_path: file, content: search }), true],
      [patch(search), true],
      [heredoc(search), true],
    ]);
  });
});

void describe('a Codex patch', () => {
  const devTools = checkout('acme', 'tools', [TRACKED_SCRIPT]);
  const tracked = path.join(devTools, TRACKED_SCRIPT);
  const patch = (...sections: string[]): HookInput =>
    tool('apply_patch', { command: ['*** Begin Patch', ...sections, '*** End Patch'].join('\n') });
  const added = (code: string): string => code.split('\n').map((line) => `+${line}`).join('\n');

  void it('is refused when it adds the search to a new file, or moves a file it adds the search to', () => {
    expect([
      [patch(`*** Add File: ${path.join(outside, 'probe.py')}`, added(FIRST_CASE)), true],
      [patch('*** Add File: probe.sh', added(SCRIPT_SEARCH)), true],
      [patch(`*** Update File: ${path.join(devTools, TRACKED_SCRIPT)}`, `*** Move to: ${path.join(devTools, 'probe.sh')}`, '@@', added(SCRIPT_SEARCH)), true],
      [patch('*** Add File: notes.md', '+x', `*** Add File: ${path.join(outside, 'probe.py')}`, added(FIRST_CASE)), true],
    ]);
  });

  void it('is refused when it adds the search to a tracked file in place of lines that held none', () => {
    expect([[patch(`*** Update File: ${tracked}`, '@@', '-echo', added(SCRIPT_SEARCH)), true]]);
  });

  void it('runs on a tracked file in place of lines that held a search, as prose, and where only a removed line holds the search', () => {
    expect([
      [patch(`*** Update File: ${tracked}`, '@@', `-${SCRIPT_SEARCH}`, added(CHANGED_SEARCH)), false],
      [patch(`*** Add File: ${path.join(outside, 'notes.md')}`, added(FIRST_CASE)), false],
      [patch(`*** Update File: ${path.join(outside, 'probe.sh')}`, '@@', `-${SCRIPT_SEARCH}`, '+echo'), false],
      [patch(`*** Delete File: ${path.join(outside, 'probe.sh')}`), false],
    ]);
  });
});

void describe("Serena's create_text_file", () => {
  const devTools = checkout('acme', 'tools', [TRACKED_SCRIPT]);
  const reviewed = checkout('acme', 'tools', [TRACKED_SCRIPT], SCRIPT_SEARCH);
  const SESSION = 'vault-by-id-test';
  after(() => {
    fs.rmSync(serenaState(SESSION), { force: true });
  });
  const create = (relative: string, content: string, session = 'vault-by-id-unset'): HookInput =>
    ({ ...tool('mcp__serena__create_text_file', { relative_path: relative, content }), session_id: session });

  void it('is refused when it writes the search to a new file, read from the session folder with no project', () => {
    expect([
      [create('probe.py', FIRST_CASE), true],
      [tool('mcp__serena__create_text_file', { relative_path: TRACKED_SCRIPT, content: SCRIPT_SEARCH }), true],
    ]);
  });

  void it("runs on a tracked file of Serena's active project that held a search, and as prose", () => {
    runAll({ ...tool('mcp__serena__activate_project', { project: reviewed }), session_id: SESSION });
    expect([
      [create(TRACKED_SCRIPT, CHANGED_SEARCH, SESSION), false],
      [create('notes.md', FIRST_CASE), false],
    ]);
  });

  void it("is refused on a tracked file of Serena's active project that held no search", () => {
    runAll({ ...tool('mcp__serena__activate_project', { project: devTools }), session_id: SESSION });
    expect([[create(TRACKED_SCRIPT, SCRIPT_SEARCH, SESSION), true]]);
  });
});

void describe('a heredoc inside a heredoc', () => {
  const nested = (file: string, code: string): HookInput => bash(`cat > ${file} <<'EOF'\ncat > a.txt <<'EOT'\nhello\nEOT\n${code}\nEOF`);

  void it('runs when the outer heredoc writes prose', () => {
    expect([[nested('notes.md', SEARCH), false]]);
  });

  void it('is refused when the outer heredoc writes a script holding the search past the inner one', () => {
    expect([[nested('probe.rb', `system("${SEARCH}")`), true]]);
  });
});

void describe('a # that starts no comment', () => {
  const method = `class A {\n  #q() { return execSync('${SEARCH}'); }\n}`;

  void it('is refused in a TypeScript private method, through Write and a heredoc', () => {
    expect([
      [tool('Write', { file_path: path.join(outside, 'p.ts'), content: method }), true],
      [bash(`cat > p.ts <<'EOF'\n${method}\nEOF`), true],
    ]);
  });

  void it('runs where # starts a comment, in a Python and a shell script', () => {
    expect([
      [tool('Write', { file_path: path.join(outside, 'p.py'), content: `x = '#'  # ${SEARCH}` }), false],
      [tool('Write', { file_path: path.join(outside, 'p.sh'), content: `echo '#' # ${SEARCH}` }), false],
    ]);
  });

  void it('reads text sent to a runner past # comments only for a shell or Python', () => {
    expect([
      [bash(`cat <<'EOF' | bash\n# ${SEARCH}\nEOF`), false],
      [bash(`cat <<'EOF' | python3\n# ${SEARCH}\nEOF`), false],
      [bash(`cat <<'EOF' | node\n${method}\nEOF`), true],
    ]);
  });

  void it('is refused in a Python script where the # sits in a string', () => {
    expect([[tool('Write', { file_path: path.join(outside, 'p.py'), content: `x = "#"; subprocess.run("${SEARCH}")` }), true]]);
  });
});

void describe('a target that cannot be read whole', () => {
  const devTools = checkout('acme', 'tools', ['locked.log', 'big.log', 'big.sh']);
  const locked = path.join(devTools, 'locked.log');
  // Over the read limit and past the longest string Node.js can hold, so reading it whole throws.
  fs.truncateSync(path.join(devTools, 'big.log'), 600 * 1024 * 1024);
  fs.writeFileSync(path.join(devTools, 'big.sh'), `${SCRIPT_SEARCH}\n${'#'.repeat(2 * 1024 * 1024)}`);
  const unreadable = (): void => {
    const read = fs.readFileSync;
    mock.method(fs, 'readFileSync', (...args: Parameters<typeof fs.readFileSync>) => {
      if (args[0] === locked) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return read(...args);
    });
  };

  void it('gives no decision to a harmless append to an unreadable or an oversized file', () => {
    unreadable();
    try {
      expect([
        [bash('echo ok >> locked.log', devTools), false],
        [bash('echo ok >> big.log', devTools), false],
      ]);
    } finally {
      mock.restoreAll();
    }
  });

  void it('refuses a search written on the same line as such an append', () => {
    unreadable();
    try {
      expect([
        [bash(`echo ok >> locked.log; cat > probe.py <<'EOF'\n${SEARCH}\nEOF`, devTools), true],
        [bash(`echo ok >> big.log; cat > probe.py <<'EOF'\n${SEARCH}\nEOF`, devTools), true],
        [bash(`echo '${SEARCH}' >> locked.log`, devTools), true],
      ]);
    } finally {
      mock.restoreAll();
    }
  });

  void it('counts a tracked file over the read limit as holding no search', () => {
    expect([[tool('Write', { file_path: path.join(devTools, 'big.sh'), content: CHANGED_SEARCH }), true]]);
  });
});

void describe('the vault servers', () => {
  void it('refuse a listing of items and a read by name, on each server', () => {
    for (const server of ['mcp__bitwarden__', 'mcp__bitwarden-2__', 'mcp__gateway__bitwarden-']) {
      expect([
        [tool(`${server}list`, { type: 'items', search: 'x' }), true],
        [tool(`${server}get`, { object: 'password', id: 'Desk app API access token' }), true],
        [tool(`${server}list`, { type: 'folders' }), false],
        [tool(`${server}get`, { object: 'password', id: ID }), false],
        [tool(`${server}get`, { object: 'folder', id: 'x' }), false],
      ]);
    }
  });
});

void describe('the refusal', () => {
  void it('says the listing form runs with the session exported first, not set on its line or given with --session', () => {
    assert.match(REASON, /`export BW_SESSION=\.\.\.` on its own line, not set on the listing's line or given with --session/u);
  });

  void it("reads what an item is for from its names, never its notes, which can hold a credential", () => {
    assert.match(REASON, /`bw get item <id> \| jq '\[\.name, \.login\.uris\[\]\?\.uri, \.fields\[\]\?\.name\]'`/u);
    assert.doesNotMatch(REASON, /bw get notes/u);
  });
});

void describe('scope', () => {
  void it('gives no decision outside an acme workspace', () => {
    assert.equal(decide(bash('bw list items', outside)), null);
  });

  void it('reads a call that names no tool or input as one it does not check', () => {
    assert.equal(decide({ cwd: base }), null);
  });

  void it('reads a call that names no folder from the process folder', () => {
    const before = process.cwd();
    process.chdir(base);
    const result = decision({ tool_name: 'Bash', tool_input: { command: 'bw list items' } });
    process.chdir(before);
    assert.equal(result, 'deny');
  });
});
