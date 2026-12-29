import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import './scope.ts';
import { decide, gate, ghOptions, LOOKUPS, missing, record, recordsDir, type Lookups, type MakeRun, type PullRequest, type StopInput } from '../hooks/pr-gate.ts';

const HOOK = fileURLToPath(new URL('../hooks/pr-gate.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-pr-gate-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
const checkout = path.join(base, 'app');
const records = path.join(base, 'records');
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const git = (...args: string[]): string => execFileSync('git', args, { cwd: checkout, encoding: 'utf8' }).trim();
function commit(name: string): string {
  fs.writeFileSync(path.join(checkout, name), name);
  git('add', name);
  git('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', name);
  return git('rev-parse', 'HEAD');
}
fs.mkdirSync(checkout);
git('init', '-q', '-b', 'feat/x');
const FIRST = commit('a.ts');

const report = (sha: string, verdict: string, where = checkout): string =>
  `check | PASS | expected: x | observed: x | evidence: y\nconsole: none\ntested: ${where} ${sha}\nverdict: ${verdict}`;
const stop = (agent: string, message: string): StopInput =>
  ({ hook_event_name: 'SubagentStop', agent_type: agent, last_assistant_message: message, cwd: base });
const passQa = (sha: string): void => {
  record(stop('skippy:qa-tester', report(sha, 'PASS')), records);
};
const bash = (command: string): StopInput => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: checkout });
const NO_LOOKUPS: Lookups = {
  localSha: (cwd, branch) => execFileSync('git', ['rev-parse', branch], { cwd, encoding: 'utf8' }).trim(),
  remoteSha: () => { throw new Error('not looked up'); },
  pullRequest: () => { throw new Error('not looked up'); },
  makefile: () => '',
  defines: LOOKUPS.defines,
  make: () => { throw new Error('not run'); },
};
const reason = (data: StopInput, lookups = NO_LOOKUPS): string | null =>
  gate(data, records, lookups)?.hookSpecificOutput.permissionDecisionReason ?? null;

beforeEach(() => {
  fs.rmSync(records, { recursive: true, force: true });
});

void describe('recording a verdict', () => {
  void it("records the verdict an agent reports for its checkout's head commit", () => {
    const file = record(stop('skippy:qa-tester', report(FIRST, 'NOTHING TO TEST')), records);
    assert.deepEqual([file, file && fs.readFileSync(file, 'utf8')], [path.join(records, `${FIRST}.qa-tester`), 'NOTHING TO TEST\n']);
  });

  void it('takes the last tested and verdict lines when the report quotes earlier ones', () => {
    const earlier = `quoted from the brief:\ntested: ${checkout} ${'0'.repeat(40)}\nverdict: PASS\n\n`;
    record(stop('skippy:qa-tester', earlier + report(FIRST, 'FAIL')), records);
    assert.equal(fs.readFileSync(path.join(records, `${FIRST}.qa-tester`), 'utf8'), 'FAIL\n');
  });

  void it('records the two lines when the report numbers them or lists them as backticked bullets', () => {
    const read = (message: string): string => {
      record(stop('skippy:qa-tester', message), records);
      return fs.readFileSync(path.join(records, `${FIRST}.qa-tester`), 'utf8');
    };
    assert.deepEqual([read(`4. counts\n5. tested: ${checkout} ${FIRST}\n6. verdict: PASS`),
      read(`- \`tested: ${checkout} ${FIRST}\`\n- \`verdict: NOTHING TO TEST\``)], ['PASS\n', 'NOTHING TO TEST\n']);
  });

  void it('records nothing for a commit that is not the checkout\'s head', () => {
    assert.equal(record(stop('skippy:qa-tester', report('1'.repeat(40), 'PASS')), records), null);
  });

  void it('records nothing while git shows a change in the checkout, which the commit does not hold', () => {
    fs.writeFileSync(path.join(checkout, 'a.ts'), 'changed');
    try {
      assert.equal(record(stop('skippy:qa-tester', report(FIRST, 'PASS')), records), null);
    } finally {
      git('checkout', '--', 'a.ts');
    }
  });

  void it('records nothing for an untracked file the commit does not hold', () => {
    fs.writeFileSync(path.join(checkout, 'new.ts'), 'new');
    try {
      assert.equal(record(stop('skippy:qa-tester', report(FIRST, 'PASS')), records), null);
    } finally {
      fs.rmSync(path.join(checkout, 'new.ts'));
    }
  });

  void it('records nothing for another agent, such as a general-purpose one handed the same brief', () => {
    assert.equal(record(stop('general-purpose', report(FIRST, 'PASS')), records), null);
  });

  void it("records nothing for a qa-tester that is not the plugin's own", () => {
    const own = report(FIRST, 'PASS');
    assert.deepEqual([record(stop('qa-tester', own), records), record(stop('other:qa-tester', own), records)], [null, null]);
  });

  void it('records nothing for a stop that names no agent', () => {
    assert.equal(record({ hook_event_name: 'SubagentStop', last_assistant_message: report(FIRST, 'PASS'), cwd: base }, records), null);
  });

  void it('records nothing for a report with no verdict line', () => {
    assert.equal(record(stop('skippy:qa-tester', `tested: ${checkout} ${FIRST}`), records), null);
  });

  void it('records for a clean worktree outside the workspace folder, such as one under ~/.cache/worktrees', () => {
    const outside = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-pr-gate-outside-'))), 'wt');
    git('worktree', 'add', '-q', '--detach', outside, FIRST);
    try {
      assert.equal(record(stop('skippy:qa-tester', report(FIRST, 'PASS', outside)), records), path.join(records, `${FIRST}.qa-tester`));
    } finally {
      git('worktree', 'remove', '--force', outside);
      fs.rmSync(path.dirname(outside), { recursive: true, force: true });
    }
  });

  void it('records nothing for a folder git cannot read as a checkout', () => {
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-pr-gate-outside-')));
    try {
      assert.equal(record(stop('skippy:qa-tester', report(FIRST, 'PASS', outside)), records), null);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});

void describe('what a commit still needs', () => {
  void it('names qa-tester when it has no verdict for it', () => {
    assert.equal(missing(FIRST, records), 'qa-tester has no verdict for it');
  });

  void it('accepts NOTHING TO TEST from qa-tester, for a change that runs nowhere a person or a caller sees it', () => {
    record(stop('skippy:qa-tester', report(FIRST, 'NOTHING TO TEST')), records);
    assert.equal(missing(FIRST, records), null);
  });

  void it('counts BLOCKED as not passed', () => {
    record(stop('skippy:qa-tester', report(FIRST, 'BLOCKED')), records);
    assert.equal(missing(FIRST, records), 'qa-tester answered BLOCKED');
  });

  void it('is nothing once qa-tester passed', () => {
    passQa(FIRST);
    assert.equal(missing(FIRST, records), null);
  });
});

void describe('a gh pr create', () => {
  void it('into develop is refused without a qa-tester pass, naming the commit and what it lacks', () => {
    record(stop('skippy:qa-tester', report(FIRST, 'FAIL')), records);
    assert.match(reason(bash('gh pr create --base develop --title t --body-file b.md')) ?? '',
      new RegExp(`head commit ${FIRST.slice(0, 12)}, and qa-tester answered FAIL\\.`, 'u'));
  });

  void it('into develop runs once qa-tester passed on its head commit', () => {
    passQa(FIRST);
    assert.equal(reason(bash('gh pr create --base develop --title t --body-file b.md')), null);
  });

  void it('is refused again after a new commit, whose head the passes do not name', () => {
    passQa(FIRST);
    const second = commit('b.ts');
    try {
      assert.match(reason(bash('gh pr create -B develop')) ?? '', new RegExp(second.slice(0, 12), 'u'));
    } finally {
      git('reset', '-q', '--hard', FIRST);
    }
  });

  void it('reads the head commit of the branch --head names', () => {
    git('branch', 'other', FIRST);
    passQa(FIRST);
    const second = commit('c.ts');
    try {
      assert.deepEqual([reason(bash('gh pr create --base=develop --head other')), reason(bash('gh pr create --base develop')) !== null],
        [null, true]);
      assert.notEqual(second, FIRST);
    } finally {
      git('reset', '-q', '--hard', FIRST);
      git('branch', '-D', 'other');
    }
  });

  void it('reads a --head the checkout has no branch for from GitHub, in the repository named', () => {
    const remote: Lookups = { ...NO_LOOKUPS, remoteSha: (repo, branch) => {
      if (repo === 'acme/app' && branch === 'feat/pushed') return FIRST;
      throw new Error('no such branch');
    } };
    const call = bash('gh pr create --base develop --head feat/pushed -R acme/app');
    const refused = reason(call, remote);
    passQa(FIRST);
    assert.deepEqual([refused !== null, reason(call, remote)], [true, null]);
  });

  void it("reads GitHub in the checkout's own repository when the call names none", () => {
    const seen: string[] = [];
    const remote: Lookups = { ...NO_LOOKUPS, remoteSha: (repo, branch, cwd) => {
      seen.push(`${repo} ${branch} ${cwd ?? ''}`);
      return FIRST;
    } };
    reason(bash('gh pr create --base develop --head feat/pushed'), remote);
    assert.deepEqual(seen, [`{owner}/{repo} feat/pushed ${checkout}`]);
  });

  void it("is refused on GitHub's commit for the branch when it differs from the checkout's and lacks a pass", () => {
    const pushed = '2'.repeat(40);
    passQa(FIRST);
    const remote: Lookups = { ...NO_LOOKUPS, remoteSha: () => pushed };
    assert.match(reason(bash('gh pr create --base develop --head feat/x'), remote) ?? '', /head commit 222222222222/u);
  });

  void it("counts only the checkout's commit after a git push earlier in the line", () => {
    passQa(FIRST);
    const remote: Lookups = { ...NO_LOOKUPS, remoteSha: () => '2'.repeat(40) };
    assert.deepEqual(['git --no-pager -C . push -u origin +HEAD:refs/heads/feat/x', 'git push -u origin HEAD', 'git push origin @', 'git push']
      .map((push) => reason(bash(`${push} && gh pr create --base develop --head feat/x`), remote)), [null, null, null, null]);
  });

  void it('reads GitHub after a push of another branch or a dry run', () => {
    passQa(FIRST);
    const remote: Lookups = { ...NO_LOOKUPS, remoteSha: () => '2'.repeat(40) };
    git('branch', 'feat/y', FIRST);
    const pushes = ['git push origin main', 'git push --dry-run', 'git push', 'git push origin HEAD', 'git push origin HEAD:feat/y',
      'git push origin feat/x:refs/heads/feat/y'].map((push) =>
      (reason(bash(`${push} && gh pr create --base develop --head feat/y`), remote) ?? '').includes('head commit 222222222222'));
    git('branch', '-D', 'feat/y');
    assert.deepEqual(pushes, [true, true, true, true, true, true]);
    assert.deepEqual(['git push origin main', 'git push --dry-run'].map((push) =>
      (reason(bash(`${push} && gh pr create --base develop --head feat/x`), remote) ?? '').includes('head commit 222222222222')), [true, true]);
  });

  void it('takes no other command earlier in the line as a push', () => {
    passQa(FIRST);
    const remote: Lookups = { ...NO_LOOKUPS, remoteSha: () => '2'.repeat(40) };
    assert.match(reason(bash('sudo true; git; git -c a=b status; echo push && gh pr create --base develop --head feat/x'), remote) ?? '',
      /head commit 222222222222/u);
  });

  void it('reads GitHub after a push when the checkout has no branch of that name', () => {
    const remote: Lookups = { ...NO_LOOKUPS, remoteSha: () => '2'.repeat(40) };
    assert.match(reason(bash('git push && gh pr create --base develop --head feat/pushed'), remote) ?? '', /head commit 222222222222/u);
  });

  void it('is refused when neither the checkout nor GitHub has the head branch', () => {
    assert.match(reason(bash('gh pr create --base develop --head feat/nowhere')) ?? '', /cannot be read from a branch of the checkout or from GitHub/u);
  });

  void it('follows a cd into the checkout it opens from', () => {
    assert.notEqual(reason({ ...bash(`cd ${checkout} && gh pr create --base develop`), cwd: base }), null);
  });

  void it('into main, a release or a gh pr create with no base, needs neither pass', () => {
    assert.deepEqual([reason(bash('gh pr create --base main --head develop')), reason(bash('gh pr create'))], [null, null]);
  });

  void it('is the only gh pr command held, beside gh pr ready', () => {
    assert.deepEqual([reason(bash('gh pr view 5')), reason(bash('gh pr edit 5 --base develop')), reason(bash('git push'))], [null, null, null]);
  });
});

void describe('a pull request marked ready', () => {
  const lookups = (pr: PullRequest): Lookups => ({ ...NO_LOOKUPS, pullRequest: () => pr });

  void it('by gh pr ready is refused without a qa-tester pass on its head commit', () => {
    assert.notEqual(reason(bash('gh pr ready 5'), lookups({ base: 'develop', sha: FIRST })), null);
  });

  void it('by gh pr ready runs once qa-tester passed, and gh pr ready --undo is not held', () => {
    passQa(FIRST);
    assert.deepEqual([reason(bash('gh pr ready 5'), lookups({ base: 'develop', sha: FIRST })),
      reason(bash('gh pr ready 5 --undo'), lookups({ base: 'develop', sha: '2'.repeat(40) }))], [null, null]);
  });

  void it('through the MCP tool is held only when it sets draft to false', () => {
    const update = (draft: boolean): StopInput => ({ tool_name: 'mcp__github__update_pull_request', cwd: base,
      tool_input: { owner: 'acme', repo: 'app', pullNumber: 5, draft } });
    const pr = lookups({ base: 'develop', sha: FIRST });
    assert.deepEqual([reason(update(false), pr) !== null, reason(update(true), pr)], [true, null]);
  });
});

void describe('a pull request opened through the GitHub MCP tool', () => {
  const create = (base: string): StopInput => ({ tool_name: 'mcp__github__create_pull_request', cwd: checkout,
    tool_input: { owner: 'acme', repo: 'app', head: 'feat/x', base } });
  const remote: Lookups = { ...NO_LOOKUPS, remoteSha: (repo, branch) => (repo === 'acme/app' && branch === 'feat/x' ? FIRST : '') };

  void it("is held on the head branch's commit on GitHub", () => {
    const refused = reason(create('develop'), remote);
    passQa(FIRST);
    assert.deepEqual([refused !== null, reason(create('develop'), remote)], [true, null]);
  });

  void it('into main needs neither pass', () => {
    assert.equal(reason(create('main'), remote), null);
  });

  void it('is refused when GitHub does not have the head branch', () => {
    passQa(FIRST);
    assert.match(reason(create('develop')) ?? '', /cannot be read from a branch of the checkout or from GitHub/u);
  });

  void it('reads a head in another fork, named owner:branch, by its branch', () => {
    const fork: StopInput = { tool_name: 'mcp__github__create_pull_request', cwd: checkout,
      tool_input: { owner: 'acme', repo: 'app', head: 'someone:feat/x', base: 'develop' } };
    passQa(FIRST);
    assert.equal(reason(fork, remote), null);
  });
});

void describe('a pull request opened or marked ready through gh api', () => {
  const ready = (pr: PullRequest): Lookups => ({ ...NO_LOOKUPS, pullRequest: () => pr });
  const OPEN = 'gh api repos/acme/app/pulls -f head=feat/x -f base=develop -F draft=true -f title=t';

  void it('opens into develop only once qa-tester passed on the head branch', () => {
    const refused = reason(bash(OPEN));
    passQa(FIRST);
    assert.deepEqual([refused !== null, reason(bash(OPEN))], [true, null]);
  });

  void it('reads the method and fields however gh api takes them', () => {
    const calls = [bash('gh api -XPOST /repos/{owner}/{repo}/pulls --raw-field=head=feat/x --field base=develop'),
      bash('gh api --method=POST repos/acme/app/pulls/ -f head=feat/x -f base=develop')];
    const refused = calls.map((call) => reason(call) !== null);
    passQa(FIRST);
    assert.deepEqual([...refused, ...calls.map((call) => reason(call))], [true, true, null, null]);
  });

  void it('reads the base and head from the JSON file --input names', () => {
    const body = path.join(base, 'body.json');
    fs.writeFileSync(body, JSON.stringify({ head: 'feat/x', base: 'develop', draft: true }));
    passQa(FIRST);
    assert.equal(reason(bash(`gh api repos/acme/app/pulls --input ${body}`)), null);
  });

  void it('holds a body file that cannot be read as JSON', () => {
    const broken = path.join(base, 'broken.json');
    fs.writeFileSync(broken, '{"head": "feat/x", "base": "main"');
    passQa(FIRST);
    assert.deepEqual([`--input ${path.join(base, 'missing.json')}`, `--input ${broken}`]
      .map((input) => (reason(bash(`gh api repos/acme/app/pulls ${input}`)) ?? '').includes('cannot be read from a branch')),
    [true, true]);
  });

  void it('holds a body file the line writes before the call, whatever an older copy says', () => {
    const body = path.join(base, 'written.json');
    fs.writeFileSync(body, JSON.stringify({ head: 'feat/x', base: 'main' }));
    passQa(FIRST);
    const line = `cat > ${body} <<'EOF'\n{"head": "feat/x", "base": "develop"}\nEOF\ngh api repos/acme/app/pulls --input ${body}`;
    assert.match(reason(bash(line)) ?? '', /cannot be read from a branch/u);
  });

  void it('holds a body file the line writes from another folder', () => {
    const sub = path.join(base, 'sub');
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, 'body.json'), JSON.stringify({ head: 'feat/x', base: 'main' }));
    passQa(FIRST);
    const line = `(cd ${sub} && cat > body.json <<'EOF'\n{"head": "feat/x", "base": "develop"}\nEOF\n) && gh api repos/acme/app/pulls --input ${sub}/body.json`;
    assert.match(reason(bash(line)) ?? '', /cannot be read from a branch/u);
  });

  void it('holds a body from standard input, whose base cannot be read', () => {
    passQa(FIRST);
    assert.match(reason(bash('gh api repos/acme/app/pulls --input -')) ?? '', /cannot be read from a branch/u);
  });

  void it('into main, and reads of pull requests, are not held', () => {
    assert.deepEqual([reason(bash('gh api repos/acme/app/pulls -f head=feat/x -f base=main')),
      reason(bash('gh api repos/acme/app/pulls')), reason(bash('gh api repos/acme/app/pulls/5')),
      reason(bash('gh api repos/acme/app/pulls/5/files'))], [null, null, null, null]);
  });

  void it("marks a draft ready through the cloud proxy's route only once qa-tester passed on its head commit", () => {
    const call = bash('gh api -X POST repos/acme/app/pulls/5/ccr/ready_for_review');
    const refused = reason(call, ready({ base: 'develop', sha: FIRST }));
    passQa(FIRST);
    assert.deepEqual([refused !== null, reason(call, ready({ base: 'develop', sha: FIRST }))], [true, null]);
  });

});

void describe("the checks only a person's machine runs", () => {
  const runs: string[] = [];
  const machine = (makefile: string, answers: Record<string, Partial<MakeRun>> = {}): Lookups => ({ ...NO_LOOKUPS,
    makefile: () => makefile,
    make: (cwd, target) => {
      runs.push(`${cwd} ${target}`);
      return { status: 0, output: `ran ${target}`, error: null, ...answers[target] };
    } });
  const create = bash('gh pr create --base develop');
  const BOTH = 'e2e-coverage:\n\tnode e2e/flow-coverage.mts\ne2e-native-proof: e2e-coverage\n';
  beforeEach(() => {
    runs.length = 0;
    passQa(FIRST);
  });

  void it('runs each target the Makefile names in the checkout and lets the commit through once both pass', () => {
    assert.deepEqual([reason(create, machine(BOTH)), runs], [null, [`${checkout} e2e-coverage`, `${checkout} e2e-native-proof`]]);
  });

  void it('refuses with the output of the target that failed, naming it', () => {
    assert.match(reason(create, machine(BOTH, { 'e2e-native-proof': { status: 2 } })) ?? '',
      new RegExp(`head commit ${FIRST.slice(0, 12)}, and make e2e-native-proof failed:\\nran e2e-native-proof\\n`, 'u'));
  });

  void it('keeps the end of a long output, where the cause is', () => {
    const long: Lookups = { ...NO_LOOKUPS, makefile: () => 'e2e-coverage:\n', make: () => ({ status: 2, output: `${'x'.repeat(5000)}the cause`, error: null }) };
    const refused = reason(create, long) ?? '';
    assert.deepEqual([refused.includes(`failed:\n${'x'.repeat(2991)}the cause\n`), refused.includes('x'.repeat(2992))], [true, false]);
  });

  void it('refuses a target that did not finish in time', () => {
    assert.match(reason(create, machine(BOTH, { 'e2e-coverage': { status: null, error: 'ETIMEDOUT' } })) ?? '',
      /make e2e-coverage did not finish in 120 seconds/u);
  });

  void it('refuses a target that exited 0 while a process it started held its output past the limit', () => {
    assert.match(reason(create, machine(BOTH, { 'e2e-coverage': { status: 0, error: 'ETIMEDOUT' } })) ?? '',
      /make e2e-coverage did not finish in 120 seconds/u);
  });

  void it('refuses with the reason when make could not start', () => {
    assert.match(reason(create, machine(BOTH, { 'e2e-coverage': { status: null, output: '', error: 'ENOENT' } })) ?? '',
      /make e2e-coverage could not run \(ENOENT\)\n/u);
  });

  void it('runs a target whose rule line has a space before the colon or names another target first', () => {
    reason(create, machine('e2e-coverage :\n\t@true\nall e2e-native-proof:\n\t@true\n'));
    assert.deepEqual(runs, [`${checkout} e2e-coverage`, `${checkout} e2e-native-proof`]);
  });

  void it('runs a target whose prerequisite has no rule, so the run itself fails on it', () => {
    reason(create, machine('e2e-coverage: generated.json\n\t@true\n'));
    assert.deepEqual(runs, [`${checkout} e2e-coverage`]);
  });

  void it('runs nothing for a Makefile that names neither target in a rule, or for none', () => {
    assert.deepEqual([reason(create, machine('test:\n\tnode --test\n# e2e-coverage: the end-to-end check\n')), reason(create, machine('')), runs],
      [null, null, []]);
  });

  void it('runs nothing for a target named only as another rule\'s prerequisite', () => {
    assert.deepEqual([reason(create, machine('all: e2e-coverage\n\t@true\n')), runs], [null, []]);
  });

  void it('runs both targets for a Makefile make cannot read, so the run refuses with make\'s reason', () => {
    reason(create, machine('e2e-coverage:\n\t@true\nifeq (a\n'));
    assert.deepEqual(runs, [`${checkout} e2e-coverage`, `${checkout} e2e-native-proof`]);
  });

  void it('runs the targets in the root of the checkout when the call runs in a folder inside it', () => {
    const inside = path.join(checkout, 'src');
    fs.mkdirSync(inside, { recursive: true });
    try {
      reason({ ...create, cwd: inside }, machine('e2e-coverage:\n'));
    } finally {
      fs.rmSync(inside, { recursive: true });
    }
    assert.deepEqual(runs, [`${checkout} e2e-coverage`]);
  });

  void it('refuses without running a target while the checkout holds a change the commit does not', () => {
    fs.writeFileSync(path.join(checkout, 'a.ts'), 'changed');
    let refused: string | null;
    try {
      refused = reason(create, machine('e2e-coverage:\n'));
    } finally {
      git('checkout', '--', 'a.ts');
    }
    assert.deepEqual([refused?.includes('make e2e-coverage run in the checkout at that commit, and') === true
      && refused.includes('has uncommitted changes'), runs], [true, []]);
  });

  void it('lets a commit whose Makefile names neither target through while the checkout holds a change', () => {
    fs.writeFileSync(path.join(checkout, 'a.ts'), 'changed');
    try {
      assert.equal(reason(create, machine('test:\n')), null);
    } finally {
      git('checkout', '--', 'a.ts');
    }
  });

  void it('runs the targets for the GitHub MCP tool in the folder the call runs in', () => {
    reason({ tool_name: 'mcp__github__create_pull_request', cwd: checkout, tool_input: { owner: 'acme', repo: 'app', head: 'feat/x', base: 'develop' } },
      { ...machine('e2e-coverage:\n'), remoteSha: () => FIRST });
    assert.deepEqual(runs, [`${checkout} e2e-coverage`]);
  });

  void it('refuses a commit the folder the call runs in does not hold', () => {
    const elsewhere: Lookups = { ...NO_LOOKUPS, makefile: () => { throw new Error('no such commit'); } };
    assert.match(reason(create, elsewhere) ?? '', new RegExp(`${checkout} does not hold it`, 'u'));
  });

  void it('runs no target before the QA agent passed', () => {
    fs.rmSync(records, { recursive: true, force: true });
    assert.deepEqual([reason(create, machine(BOTH))?.includes('qa-tester has no verdict for it'), runs], [true, []]);
  });

  void it('runs no target for a release into main', () => {
    assert.deepEqual([reason(bash('gh pr create --base main --head develop'), machine(BOTH)), runs], [null, []]);
  });

  void it('runs the targets for gh pr ready in the folder the call runs in', () => {
    reason(bash('gh pr ready 5'), { ...machine('e2e-coverage:\n'), pullRequest: () => ({ base: 'develop', sha: FIRST }) });
    assert.deepEqual(runs, [`${checkout} e2e-coverage`]);
  });
});

void describe('the make lookups', () => {
  const repo = path.join(base, 'make');
  fs.mkdirSync(repo);
  const inRepo = (...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  inRepo('init', '-q');
  const MAKEFILE = 'e2e-coverage:\n\t@echo covered\n\t@exit 3\n';
  fs.writeFileSync(path.join(repo, 'Makefile'), MAKEFILE);
  inRepo('add', 'Makefile');
  inRepo('-c', 'user.name=t', '-c', 'user.email=t@example.test', 'commit', '-qm', 'make');
  const WITH_MAKEFILE = inRepo('rev-parse', 'HEAD');

  void it("read a commit's Makefile, and nothing for a commit with none", () => {
    assert.deepEqual([LOOKUPS.makefile(repo, WITH_MAKEFILE), LOOKUPS.makefile(checkout, FIRST)], [MAKEFILE.trim(), '']);
  });

  void it('throw for a commit the checkout does not hold', () => {
    assert.throws(() => LOOKUPS.makefile(checkout, WITH_MAKEFILE));
  });

  void it("run a target and answer its exit status and output", () => {
    const run = LOOKUPS.make(repo, 'e2e-coverage');
    assert.deepEqual([run.status, run.output.split('\n')[0], run.error], [2, 'covered', null]);
  });

  void it('find a rule without running its recipe, which make -n runs for a + line', () => {
    const ran = path.join(repo, 'ran');
    assert.deepEqual([LOOKUPS.defines(repo, `e2e-coverage:\n\t+touch ${ran}\n`, 'e2e-coverage'), fs.existsSync(ran)], [true, false]);
  });

  void it('answer why make could not start, with no output', () => {
    assert.deepEqual(LOOKUPS.make(path.join(repo, 'missing'), 'e2e-coverage'), { status: null, output: '', error: 'ENOENT' });
  });
});

void describe('a call that is not a pull request opening', () => {
  void it('is not held without a tool name or input', () => {
    assert.equal(reason({ hook_event_name: 'PreToolUse' }), null);
  });

  void it('is read from the process folder when the input names none', () => {
    const seen: string[] = [];
    const lookups: Lookups = { ...NO_LOOKUPS, localSha: (cwd) => { seen.push(cwd); return FIRST; } };
    reason({ tool_name: 'Bash', tool_input: { command: 'gh pr create --base develop --head feat/x' } }, lookups);
    assert.deepEqual(seen, [process.cwd()]);
  });
});

void describe('gh pr options', () => {
  void it('reads long and short names, values after = and the pull request named', () => {
    const [opts, target] = ghOptions(['5', '-B', 'develop', '--head=feat/x', '-R', 'acme/app', '--draft']);
    assert.deepEqual([Object.fromEntries(opts), target], [{ '--base': 'develop', '--head': 'feat/x', '--repo': 'acme/app' }, '5']);
  });

  void it('reads an option left with no value as empty', () => {
    assert.deepEqual(Object.fromEntries(ghOptions(['--base'])[0]), { '--base': '' });
  });
});

void describe('the GitHub lookups', () => {
  const bin = path.join(base, 'bin');
  const log = path.join(base, 'gh.log');
  const PATH = process.env['PATH'];
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$GH_LOG"\ncase "$1" in api) echo "$GH_SHA" ;; pr) printf \'%s\' "$GH_ANSWER" ;; esac\n', { mode: 0o755 });
  const calls = (): string[] => fs.readFileSync(log, 'utf8').trim().split('\n');
  beforeEach(() => {
    fs.rmSync(log, { force: true });
    Object.assign(process.env, { PATH: `${bin}:${PATH ?? ''}`, GH_LOG: log, GH_SHA: FIRST, GH_ANSWER: JSON.stringify({ baseRefName: 'develop', headRefOid: FIRST }) });
  });
  after(() => {
    process.env['PATH'] = PATH;
  });

  void it("read a branch's commit on GitHub", () => {
    assert.deepEqual([LOOKUPS.remoteSha('acme/app', 'feat/x'), calls()], [FIRST, [`api repos/acme/app/commits/feat/x --jq .sha`]]);
  });

  void it('read the pull request named, in the repository named', () => {
    assert.deepEqual([LOOKUPS.pullRequest(checkout, '5', 'acme/app'), calls()],
      [{ base: 'develop', sha: FIRST }, ['pr view 5 --repo acme/app --json baseRefName,headRefOid']]);
  });

  void it("read the checkout's own pull request when none is named", () => {
    LOOKUPS.pullRequest(checkout, undefined, undefined);
    assert.deepEqual(calls(), ['pr view --json baseRefName,headRefOid']);
  });

  void it('refuse an answer that is not an object', () => {
    process.env['GH_ANSWER'] = 'null';
    assert.throws(() => LOOKUPS.pullRequest(checkout, '5', undefined), /gh pr view answered no object/u);
  });

  void it("read a local branch's commit", () => {
    assert.equal(LOOKUPS.localSha(checkout, 'feat/x'), FIRST);
  });
});

void describe('where the verdicts are kept', () => {
  void it('is ~/.skippy/pr-gate unless SKIPPY_PR_GATE_DIR names another folder', () => {
    const kept = process.env['SKIPPY_PR_GATE_DIR'];
    delete process.env['SKIPPY_PR_GATE_DIR'];
    try {
      assert.equal(recordsDir(), path.join(os.homedir(), '.skippy', 'pr-gate'));
    } finally {
      if (kept !== undefined) process.env['SKIPPY_PR_GATE_DIR'] = kept;
    }
  });

  void it('gives no decision for an input that names no folder', () => {
    assert.equal(decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh pr create --base develop' } }), null);
  });
});

void describe('the hook as Claude Code runs it', () => {
  const run = (input: object, start = ''): string => spawnSync('node', [HOOK],
    { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, SKIPPY_PR_GATE_DIR: records, CLAUDE_PROJECT_DIR: start } }).stdout;

  void it('records on SubagentStop and then lets the pull request through', () => {
    const refused = run(bash('gh pr create --base develop'));
    run(stop('skippy:qa-tester', report(FIRST, 'PASS')));
    assert.deepEqual([refused.includes('"permissionDecision":"deny"'), run(bash('gh pr create --base develop'))], [true, '']);
  });

  void it('names in the refusal of the commit it gets to why the hook wrote no verdict', () => {
    const gaps = (message: string): string | null => {
      fs.rmSync(records, { recursive: true, force: true });
      run(stop('skippy:qa-tester', message));
      return missing(FIRST, records);
    };
    fs.writeFileSync(path.join(checkout, 'a.ts'), 'changed');
    let dirty: string | null;
    try {
      dirty = gaps(report(FIRST, 'PASS'));
    } finally {
      git('checkout', '--', 'a.ts');
    }
    const lead = 'qa-tester has no verdict for it; its last report was not recorded because';
    assert.deepEqual([gaps(report('1'.repeat(40), 'PASS')), dirty, gaps(report(FIRST, 'PASS', os.tmpdir()))], [
      `${lead} ${checkout} is at ${FIRST.slice(0, 12)}, not the reported 111111111111`,
      `${lead} ${checkout} has uncommitted changes, which the commit does not hold`,
      `${lead} git cannot read ${os.tmpdir()} as a checkout`,
    ]);
  });

  void it('keeps a reason to the commit it was about', () => {
    fs.writeFileSync(path.join(checkout, 'a.ts'), 'changed');
    try {
      record(stop('skippy:qa-tester', report(FIRST, 'PASS')), records);
    } finally {
      git('checkout', '--', 'a.ts');
    }
    assert.equal(missing('2'.repeat(40), records), 'qa-tester has no verdict for it');
  });

  void it('names git as unable to read a checkout whose status fails after its HEAD reads', () => {
    const outside = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-pr-gate-index-'))), 'wt');
    git('worktree', 'add', '-q', '--detach', outside, FIRST);
    try {
      fs.writeFileSync(execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'index'], { cwd: outside, encoding: 'utf8' }).trim(), 'not an index');
      record(stop('skippy:qa-tester', report(FIRST, 'PASS', outside)), records);
      assert.equal(missing(FIRST, records),
        `qa-tester has no verdict for it; its last report was not recorded because git cannot read ${outside} as a checkout`);
    } finally {
      git('worktree', 'remove', '--force', outside);
      fs.rmSync(path.dirname(outside), { recursive: true, force: true });
    }
  });

  void it('records nothing for a session outside an acme workspace', () => {
    run({ ...stop('skippy:qa-tester', report(FIRST, 'PASS')), cwd: os.tmpdir() });
    assert.equal(fs.existsSync(path.join(records, `${FIRST}.qa-tester`)), false);
  });

  void it('records for a session started in the workspace whose folder has since moved outside it', () => {
    run({ ...stop('skippy:qa-tester', report(FIRST, 'PASS')), cwd: os.tmpdir() }, base);
    assert.equal(fs.readFileSync(path.join(records, `${FIRST}.qa-tester`), 'utf8'), 'PASS\n');
  });

  void it('gives no decision in Codex, which marks its input with turn_id and records no verdict', () => {
    assert.equal(run({ ...bash('gh pr create --base develop'), turn_id: 't1' }), '');
  });

  void it('gives no decision outside an acme workspace', () => {
    assert.equal(run({ ...bash('gh pr create --base develop'), cwd: os.tmpdir() }), '');
  });
});
