import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { decide as runAll } from '../hooks/run.ts';
import { decide, reason } from '../hooks/vault-by-id.ts';
import type { HookInput } from '../hooks/lib.ts';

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

/** A git checkout whose origin is the acme repository named. */
function checkout(repository: string): string {
  const folder = fs.mkdtempSync(path.join(base, 'checkout-'));
  spawnSync('git', ['-C', folder, 'init', '-q']);
  spawnSync('git', ['-C', folder, 'remote', 'add', 'origin', `git@github.com:acme/${repository}.git`]);
  return folder;
}

/** Each call with whether it must be refused. */
function expect(cases: [HookInput, boolean][]): void {
  const wrong = cases.filter(([data, refused]) => (decision(data) === 'deny') !== refused);
  assert.deepEqual(wrong.map(([data]) => data.tool_input), []);
}

void describe('the two searches that read the wrong item, through run.ts', () => {
  void it('refuses a script written by heredoc that takes the first search result', () => {
    const script = `cat > common.py <<'EOF'\nimport json, subprocess\n${FIRST_CASE}\nEOF`;
    assert.equal(runAll(bash(script))?.hookSpecificOutput.permissionDecisionReason, REASON);
  });

  void it("refuses a search whose first result's password is taken", () => {
    const line = 'T=$(bw list items --search "Desk API access token" | jq -r \'.[0].login.password\')';
    assert.equal(runAll(bash(line))?.hookSpecificOutput.permissionDecisionReason, REASON);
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
      [bash(`bash -c "${SEARCH}"`), true],
      [bash(`eval '${SEARCH}'`), true],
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
      [bash('bw list items --search a \\\n  | jq -r \'.[]|[.id,.name]|@tsv\''), false],
    ]);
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
      [bash('2> /dev/null bw list items'), true],
    ]);
  });

  void it('runs by full id, by a variable it cannot see, and for what is not an item', () => {
    expect([
      [bash(`bw get item ${ID}`), false],
      [bash(`bw get item ${ID} 2>/dev/null`), false],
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
      [bash('cat > probe.py <<\'EOF\'\nsubprocess.check_output([\n    "bw",\n    "list",\n    "items",\n])\nEOF'), true],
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

void describe('a script a file tool writes', () => {
  const other = checkout('tools');
  const workspace = checkout('workspace');
  // A worktree of the workspace checkout, as an engineer's session works in.
  spawnSync('git', ['-C', workspace, '-c', 'user.email=t@example.com', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'start']);
  const worktree = path.join(base, `worktree-${String(Math.random()).slice(2, 8)}`);
  spawnSync('git', ['-C', workspace, 'worktree', 'add', '-q', worktree]);
  const content = `import json, subprocess\n${FIRST_CASE}`;

  void it('is refused anywhere but plugin/ of the workspace checkout, through Write, Edit and MultiEdit', () => {
    expect([
      [tool('Write', { file_path: path.join(workspace, 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(workspace, 'scratch', 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(workspace, 'plugin-copy', 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(worktree, 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(outside, 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(outside, 'new', 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(other, 'common.py'), content }), true],
      [tool('Write', { file_path: path.join(other, 'plugin', 'common.py'), content }), true],
      [tool('Edit', { file_path: path.join(other, 'common.py'), old_string: 'pass', new_string: FIRST_CASE }), true],
      [tool('MultiEdit', { file_path: path.join(other, 'common.py'), edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'pass', new_string: FIRST_CASE }, 'x'] }), true],
    ]);
  });

  void it('runs in plugin/ of the workspace checkout or a worktree of it, as prose, or without the search', () => {
    expect([
      [tool('Write', { file_path: path.join(workspace, 'plugin', 'tests', 'x.test.ts'), content }), false],
      [tool('Edit', { file_path: path.join(workspace, 'plugin', 'hooks', 'probe.ts'), old_string: 'a', new_string: FIRST_CASE }), false],
      [tool('MultiEdit', { file_path: path.join(workspace, 'plugin', 'probe.ts'), edits: [{ old_string: 'a', new_string: FIRST_CASE }] }), false],
      [tool('Write', { file_path: path.join(worktree, 'plugin', 'tests', 'x.test.ts'), content }), false],
      [tool('Write', { file_path: path.join(other, 'notes.md'), content }), false],
      [tool('Edit', { file_path: path.join(other, 'notes.md'), old_string: 'a', new_string: FIRST_CASE }), false],
      [tool('MultiEdit', { file_path: path.join(other, 'notes.md'), edits: [{ old_string: 'a', new_string: FIRST_CASE }] }), false],
      [tool('Write', { file_path: path.join(outside, 'probe.py'), content: 'print(1)' }), false],
    ]);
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
