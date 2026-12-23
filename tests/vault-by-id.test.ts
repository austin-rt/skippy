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

const bash = (command: string, cwd = base): HookInput => ({ tool_name: 'Bash', tool_input: { command }, cwd });
const tool = (name: string, input: Record<string, unknown>, cwd = base): HookInput => ({ tool_name: name, tool_input: input, cwd });
const decision = (data: HookInput): string | undefined => decide(data)?.hookSpecificOutput.permissionDecision;

/** Each call with whether it must be refused. */
function expect(cases: [HookInput, boolean][]): void {
  const wrong = cases.filter(([data, refused]) => (decision(data) === 'deny') !== refused);
  assert.deepEqual(wrong.map(([data]) => data.tool_input), []);
}

void describe('the two searches that read the wrong item, through run.ts', () => {
  void it('refuses a script written by heredoc that takes the first search result', () => {
    const script = "cat > common.py <<'EOF'\nimport json, subprocess\n"
      + 'def secret(q):\n    return json.loads(subprocess.check_output(["bw","list","items","--search",q]))[0]["login"]["password"]\nEOF';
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
      [bash(`${LISTING} | head -1`), true],
      [bash(`${LISTING} > ids.tsv`), true],
      [bash(`{ ${LISTING}; } | head -1`), true],
      [bash(`for s in a b; do ${LISTING}; done | head -1`), true],
      [bash(`echo "$(${LISTING})"`), true],
      [bash(`ID=$(true; ${LISTING}; )`), true],
      [bash(`ID=\`true; ${LISTING};\``), true],
      [bash('bw list items --search "`bw list items >&2`" | jq -r \'.[]|[.id,.name]|@tsv\''), true],
      [bash('bw list items --search "$(bw list items >&2)" | jq -r \'.[]|[.id,.name]|@tsv\''), true],
      [bash('bw \\\nlist items'), true],
      [bash(`for s in a; do ${LISTING}; done </dev/null 2>&1 | head -1`), true],
      [bash(`for s in a; do ${LISTING}; done < <(echo a) 2>"e.log" | head -1`), true],
      [bash(`for s in a; do ${LISTING}; done > ids.tsv`), true],
      [bash(`for s in a; do ${LISTING}; done &> ids.tsv`), true],
      [bash(`(cd /; ${LISTING} || true) | head -1`), true],
      [bash(`(true; ${LISTING} || echo x) > ids.tsv`), true],
      [bash('# a note \\\nbw list items'), true],
      [bash('echo a\\\\\nbw list items'), true],
      [bash('\\\nbw list items'), true],
      [bash('bw \\\n  list items --search a \\\n  | head -1'), true],
      [bash('b\\\nw list items'), true],
      [bash("bash -c 'bw \\\nlist items'"), true],
      [bash('bash -c "bw list items 2>&1"'), true],
      [bash("bash <<'EOF'\nbw \\\nlist items\nEOF"), true],
      [bash('echo $# ${#x} $((16#ff)) a#b; b\\\nw list items'), true],
      [bash(`>all.json \\\n${LISTING}`), true],
      [bash(`>then ${LISTING}`), true],
      [bash(`${LISTING} &> ids.tsv`), true],
      [bash(`for i in 1; do ${LISTING}; done \\\n| head -1`), true],
      [bash(`while read s; do ${LISTING}; done <&0 < a\\;b | head -1`), true],
      [bash(`for s in a; do ${LISTING}; done <& 0 2>&$e | head -1`), true],
      [bash(`if true; then ${LISTING}; fi 2>&- > ids.tsv`), true],
      [bash(`mapfile -t a < <(:; ${LISTING}; :)`), true],
      [bash(`X=$(case a in a) :;; esac; ${LISTING}; true)`), true],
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
      [bash(`for s in a b; do ${LISTING}; done`), false],
      [bash(`if true; then ${LISTING}; fi`), false],
      [bash(`for s in a; do ${LISTING}; done 2>/dev/null`), false],
      [bash(`for s in a; do ${LISTING}; done >&2`), false],
      [bash(`echo \${HOME} | wc -c; ${LISTING}`), false],
      [bash(`x=$(date) | cat; ${LISTING}`), false],
      [bash(`echo done {a,b} | wc -c; find . -exec ls {} + | wc -l; ${LISTING}`), false],
      [bash(`${LISTING} && echo ok`), false],
      [bash(`echo "see make 2>&1"; ${LISTING}`), false],
      [bash('bw \\\n  list items --search a \\\n  | jq -r \'.[]|[.id,.name]|@tsv\''), false],
      [bash(`# it's a listing\n${LISTING}`), false],
      [bash(`echo '\`'; ${LISTING}`), false],
      [bash(`cat > n.md <<'EOF'\nit's\nEOF\n${LISTING}`), false],
      [bash('bw list items --search "$s" \\\n  |\n  jq -r \'.[]|[.id,.name]|@tsv\''), false],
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
      [bash('echo hi # a note \\\nbw get password "a name"'), true],
      [bash('T=$(bw get \\\n  password "a name")'), true],
      [bash('echo a\\\n#; bw get password "a name"'), true],
      [bash('cat > notes.md <<\'EOF\'\nfoo \\\nEOF\nbw get password "a name"'), true],
      [bash('> out.txt bw get password "a name"'), true],
      [bash('sh -c \'bw \\\n get password "a name"\''), true],
      [bash('bw 2>&1 get password "a name"'), true],
      [bash('bw 2>&"-" list items'), true],
      [bash('bw >&"1-" list items'), true],
      [bash("bw <& '-' get password 'a name'"), true],
    ]);
  });

  void it('runs by full id, by a variable it cannot see, and for what is not an item', () => {
    expect([
      [bash(`bw get item ${ID}`), false],
      [bash('bw get item "$ID"'), false],
      [bash('bw get template item'), false],
      [bash(`bw get attachment x --itemid ${ID}`), false],
      [bash('bw get item'), false],
      [bash(`2>/dev/null bw get item \\\n  ${ID}`), false],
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
      [bash(`tee probe.ts <<'EOF'\nexecSync('${SEARCH}')\nEOF`), true],
      [bash(`echo 'T=$(${SEARCH} | jq -r .[0].login.password)' > probe.sh`), true],
      [bash(`printf '%s' '${SEARCH}' > probe.sh`), true],
      [bash(`>probe.sh echo '${SEARCH}'`), true],
      [bash(`cat <<<'${SEARCH}' > probe.sh`), true],
      [bash(`echo '${SEARCH}' 1>&2 > probe.sh`), true],
      [bash(`echo '> ${SEARCH}' > probe.sh`), true],
      [bash(`echo '<<<x' '${SEARCH}' > probe.sh`), true],
      [bash(`X=1 >probe.sh echo '${SEARCH}'`), true],
      [bash(`if true; then >probe.sh printf '${SEARCH}'; fi`), true],
      [bash(`echo '${SEARCH}' 2>& 1 > probe.sh`), true],
      [bash(`echo '${SEARCH}' 1>&"1-"`), true],
      [bash(`exec 3>probe.sh; echo '${SEARCH}' >&3`), true],
      [bash(`printf 'set -e\\n${SEARCH}\\n' 1> probe.sh`), true],
      [bash(`echo '${SEARCH}' 1>probe.sh`), true],
      [bash(`cat > probe.sh <<< '${SEARCH}'`), true],
      [bash(`echo '${SEARCH}' > /dev/shm/probe.sh`), true],
      [bash(`cat <<'EOF' \\\n  > probe.sh\nbw \\\n  list items\nEOF`), true],
      [bash(`python3 -c 'import os; os.system("bw list \\\n items")'`), true],
      [bash(`node --eval 'require("child_process").execFileSync("bw", ["list", "items", "--search", q])'`), true],
      [bash(`python3 -I -c 'import os; os.system("${SEARCH}")'`), true],
      [bash(`python3.12 -c 'import os; os.system("bw list --search x items")'`), true],
      [bash(`awk 'BEGIN { system("bw --session=s \\"$(cat f)\\" list items") }'`), true],
      [bash('cat > probe.py <<\'EOF\'\nsubprocess.check_output([\n    "bw",\n    "list",\n    "items",\n])\nEOF'), true],
      [bash(`cat > probe.sh <<'EOF'\nT=$(bw --session "$S" list items --search x | jq -r '.[0].login.password')\nEOF`), true],
      [bash(`(echo '${SEARCH}') > probe.sh`), true],
    ]);
  });

  void it('runs where the words only mention it: a comment, a commit, prose, a grep, or code that does not search', () => {
    expect([
      [bash(`gh issue comment 5 --body "${SEARCH}"`), false],
      [bash(`git commit -m "Stop running ${SEARCH}"`), false],
      [bash(`cat > notes.md <<'EOF'\n${SEARCH}\nEOF`), false],
      [bash(`cat > notes.md <<'EOF'\nfoo \\\nEOF\necho 'bw list items' 2> err.log`), false],
      [bash(`grep -rn "${SEARCH}" . > hits.json`), false],
      [bash(`echo '${SEARCH}' > /dev/null`), false],
      [bash(`echo '${SEARCH}' > notes.txt`), false],
      [bash('env > env.json'), false],
      [bash(`echo '${SEARCH} is refused' 1>&2`), false],
      [bash(`echo '${SEARCH} is refused' 1>& "2"`), false],
      [bash(`echo '${SEARCH} is refused' >&2-`), false],
      [bash(`echo '${SEARCH} is refused' 1>&-`), false],
      [bash(`echo '${SEARCH} is refused' >&"2"-`), false],
      [bash(`echo 'it'\\''s \\\nfine'; ${LISTING}`), false],
      [bash(`cat <<'EOF'\n${SEARCH}\nEOF`), false],
      [bash(`cat > probe.ts <<'EOF'\nconsole.log(1)\nEOF`), false],
      [bash("python3 -c 'print(1)'"), false],
      [bash(`node -e 'console.log("bw", "is the vault cli")'`), false],
      [bash(`node -e 'console.log("bw is the vault cli, and a list of its commands names items")'`), false],
      [bash(`node -e 'console.log("bw is the vault cli this team signs in to for its work, and these are list items")'`), false],
      [bash(`echo "("; ${LISTING}`), false],
    ]);
  });
});

void describe('a script the Write tool writes', () => {
  const checkout = fs.mkdtempSync(path.join(base, 'checkout-'));
  spawnSync('git', ['-C', checkout, 'init', '-q']);
  spawnSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'git@github.com:acme/tools.git']);
  const content = `subprocess.run(["bw", "list", "items", "--search", q])`;

  void it('is refused outside an acme checkout, in a folder that does not exist yet too', () => {
    expect([
      [tool('Write', { file_path: path.join(outside, 'probe.py'), content }), true],
      [tool('Write', { file_path: path.join(outside, 'new', 'probe.py'), content }), true],
    ]);
  });

  void it('runs in an acme checkout, as prose, or without the search', () => {
    expect([
      [tool('Write', { file_path: path.join(checkout, 'set-secrets.py'), content }), false],
      [tool('Write', { file_path: path.join(outside, 'notes.md'), content }), false],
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
