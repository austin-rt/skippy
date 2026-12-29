// The rerun gate: a failed run starts again only once the call says what failed, why and how that is known, and after a
// second failure only with the issue or pull request that holds the cause.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import './scope.ts';
import { decide, failuresOf, rerunOf, type Job, type Rerun, type Tried } from '../hooks/rerun-gate.ts';
import { expanded } from '../hooks/shell-words.ts';

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-gate-'));
fs.writeFileSync(path.join(workspace, '.agent-workspace'), '');
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-gate-outside-'));
after(() => {
  for (const folder of [workspace, outside]) fs.rmSync(folder, { recursive: true });
});

const WHY = 'RERUN_WHY="search story: slowness: the runner read 97% CPU while it waited"';
const failedOnce: Tried = { conclusion: 'failure', failures: 1 };
const failedTwice: Tried = { conclusion: 'failure', failures: 2 };
// Each attempt has its own day, and each of its jobs runs for the hour before the one it names, so 2 waits on 1.
const job = (name: string, attempt: number, conclusion: string, hour = 1, day = attempt): Job => ({
  name, attempt, conclusion, startedAt: `2026-12-0${String(day)}T0${String(hour - 1)}:00:00Z`, endedAt: `2026-12-0${String(day)}T0${String(hour)}:00:00Z`,
});

/** The refusal of a command whose run ended as tried says, or null. */
function refusal(command: string, tried: Tried | Error, cwd = workspace): string | null {
  const answer = decide({ tool_name: 'Bash', cwd, tool_input: { command } }, () => {
    if (tried instanceof Error) throw tried;
    return tried;
  });
  return answer?.hookSpecificOutput.permissionDecisionReason ?? null;
}

const read = (line: string): Rerun | null => rerunOf(expanded(line)[0] ?? []);

void describe('a run that failed once', () => {
  void it('does not start again with no reason', () => {
    assert.match(refusal('gh run rerun 12 -R acme/common --failed', failedOnce) ?? '', /has to be looked into before it runs again/);
  });
  void it('does not start again with no reason when only a gate that waits on a cancelled job failed', () => {
    assert.match(refusal('gh run rerun 12', { conclusion: 'failure', failures: 0 }) ?? '', /looked into/);
  });
  void it('does not start again with no reason when it ended cancelled, as one past its time limit does', () => {
    assert.match(refusal('gh run rerun 12', { conclusion: 'cancelled', failures: 1 }) ?? '', /looked into/);
  });
  void it('starts again once the call names what failed, its cause and the evidence', () => {
    assert.equal(refusal(`${WHY} gh run rerun 12 -R acme/common`, failedOnce), null);
  });
  void it('does not start again for a cause that is none of the four', () => {
    assert.match(refusal('RERUN_WHY="search story: flaky: it passed before" gh run rerun 12', failedOnce) ?? '', /looked into/);
  });
  void it('does not start again with no evidence', () => {
    assert.match(refusal('RERUN_WHY="search story: slowness: " gh run rerun 12', failedOnce) ?? '', /looked into/);
  });
  void it('does not start again when the reason leaves out what failed', () => {
    assert.match(refusal('RERUN_WHY=": time limit: cut off at 60 minutes" gh run rerun 12', failedOnce) ?? '', /looked into/);
  });
});

void describe('a run that failed twice', () => {
  void it('does not start a third time on a reason alone', () => {
    assert.match(refusal(`${WHY} gh run rerun 12`, failedTwice) ?? '', /has failed 2 times/);
  });
  void it('does not start a third time on an issue with no cause', () => {
    assert.match(refusal('RERUN_WHY="see common#1" gh run rerun 12', failedTwice) ?? '', /has failed 2 times/);
  });
  void it('does not start a third time on a link to the issues with no number', () => {
    assert.match(refusal('RERUN_WHY="search story: broken code: https://github.com/acme/common/issues/" gh run rerun 12', failedTwice) ?? '',
      /has failed 2 times/);
  });
  void it('starts again once the evidence names the issue that holds the cause by repository and number', () => {
    assert.equal(refusal('RERUN_WHY="search story: broken code: filed as common#1" gh run rerun 12', failedTwice), null);
  });
  void it('starts again once the evidence links the pull request that fixes the cause', () => {
    assert.equal(refusal('RERUN_WHY="search story: broken code: https://github.com/acme/common/pull/2" gh run rerun 12', failedTwice), null);
  });
});

void describe('what the gate leaves alone', () => {
  void it('lets a run that passed start again', () => {
    assert.equal(refusal('gh run rerun 12', { conclusion: 'success', failures: 0 }), null);
  });
  void it('lets a run that was skipped start again', () => {
    assert.equal(refusal('gh run rerun 12', { conclusion: 'skipped', failures: 0 }), null);
  });
  void it('lets a run that ended neutral start again', () => {
    assert.equal(refusal('gh run rerun 12', { conclusion: 'neutral', failures: 0 }), null);
  });
  void it('lets a run that was only cancelled start again', () => {
    assert.equal(refusal('gh run rerun 12', { conclusion: 'cancelled', failures: 0 }), null);
  });
  void it('gives no decision outside an acme workspace', () => {
    assert.equal(refusal('gh run rerun 12', failedOnce, outside), null);
  });
  void it('gives no decision on another tool', () => {
    assert.equal(decide({ tool_name: 'Write', cwd: workspace, tool_input: { command: 'gh run rerun 12' } }, () => failedOnce), null);
  });
});

void it('asks for the reason when GitHub cannot say how the run ended', () => {
  assert.match(refusal('gh run rerun "$RUN"', new Error('HTTP 404')) ?? '', /looked into/);
});

void describe('how many times a run has failed', () => {
  void it('leaves out an attempt that passed', () => {
    assert.equal(failuresOf([job('e2e', 1, 'success'), job('e2e', 2, 'failure')]), 1);
  });
  void it('leaves out an attempt that was cancelled', () => {
    assert.equal(failuresOf([job('e2e', 1, 'cancelled'), job('e2e', 2, 'failure')]), 1);
  });
  void it('counts an attempt that ran out of time', () => {
    assert.equal(failuresOf([job('e2e', 1, 'timed_out'), job('e2e', 2, 'failure')]), 2);
  });
  void it('leaves out an earlier failure of a job that has passed since', () => {
    assert.equal(failuresOf([job('android', 1, 'failure'), job('android', 2, 'failure'), job('android', 3, 'success'), job('report', 3, 'failure')]), 1);
  });
  void it('is the highest count when several jobs failed', () => {
    assert.equal(failuresOf([job('e2e', 1, 'failure'), job('e2e', 2, 'failure'), job('static', 2, 'failure')]), 2);
  });
  void it('counts once a failure that a later attempt lists without running it again', () => {
    assert.equal(failuresOf([job('e2e', 1, 'failure'), job('e2e', 2, 'failure', 1, 1)]), 1);
  });
  void it('leaves out a gate that failed because the job it waits on did', () => {
    assert.equal(failuresOf([job('e2e', 1, 'failure'), job('gate', 1, 'failure', 2), job('static', 2, 'failure'), job('gate', 2, 'failure', 2)]), 1);
  });
  void it('leaves out a gate that failed because the job it waits on was cancelled', () => {
    assert.equal(failuresOf([job('e2e', 1, 'cancelled'), job('gate', 1, 'failure', 2), job('e2e', 2, 'cancelled'), job('gate', 2, 'failure', 2)]), 0);
  });
  void it('counts every failure of a job that failed once with no other broken before it', () => {
    assert.equal(failuresOf([job('gateway', 1, 'failure'), job('stories', 1, 'failure', 2), job('gateway', 2, 'success'), job('stories', 2, 'failure', 2)]), 2);
  });
  void it('counts a job that failed after the ones before it passed', () => {
    assert.equal(failuresOf([job('build', 1, 'success'), job('e2e', 1, 'failure', 2), job('build', 2, 'success'), job('e2e', 2, 'failure', 2)]), 2);
  });
  void it('counts the earlier failures of a job that was cancelled in the last attempt', () => {
    assert.equal(failuresOf([job('e2e', 1, 'failure'), job('e2e', 2, 'failure'), job('e2e', 3, 'cancelled')]), 2);
  });
  void it("is the named job's own count when the call names one", () => {
    assert.equal(failuresOf([job('e2e', 1, 'failure'), job('e2e', 2, 'failure'), job('static', 2, 'failure')], 'static'), 1);
  });
});

void describe('the hook as a command', () => {
  const bin = path.join(workspace, 'bin');
  fs.mkdirSync(bin);
  const listed = (id: number, name: string, attempt: number, conclusion: string): object => ({
    id, name, run_attempt: attempt, conclusion, started_at: `2026-12-0${String(attempt)}T00:00:00Z`, completed_at: `2026-12-0${String(attempt)}T01:00:00Z`,
  });
  // The jobs of every attempt, in the two pages gh reads them in. Job 1 ran past its limit, and someone stopped job 2.
  const pages = JSON.stringify([
    { jobs: [listed(1, 'e2e', 1, 'cancelled'), listed(2, 'static', 2, 'cancelled')] },
    { jobs: [listed(3, 'e2e', 3, 'failure'), listed(4, 'static', 3, 'failure')] },
  ]);
  /** What the hook prints for a rerun when gh answers for that run or job with this. */
  const run = (asked: string, target: string, answer: string): string => {
    fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$*" in
  "api repos/acme/common/actions/${target}") echo '${answer}' ;;
  "api repos/acme/common/actions/runs/12/jobs?filter=all&per_page=100 --paginate --slurp") echo '${pages}' ;;
  "api repos/acme/common/check-runs/1/annotations") echo '[null, {"message": "The job has exceeded the maximum execution time of 1h0m0s"}, {"message": "The operation was canceled."}]' ;;
  "api repos/acme/common/check-runs/2/annotations") echo '[{"message": "The run was canceled by @someone."}]' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    return execFileSync(process.execPath, [path.join(import.meta.dirname, '../hooks/rerun-gate.ts')], {
      // The input names no folder, so the hook goes by the one it runs in.
      cwd: workspace, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${String(process.env['PATH'])}` },
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: `${WHY} gh run rerun ${asked} --repo acme/common` } }),
    });
  };
  void it("reads from GitHub how many times the run's jobs failed, one cut off by its time limit among them", () => {
    assert.match(run('12', 'runs/12', '{"conclusion": "failure"}'), /has failed 2 times/);
  });
  void it('reads how many times the job it names failed, over the attempts of its run', () => {
    assert.equal(run('-j 34', 'jobs/34', '{"run_id": 12, "name": "static", "conclusion": "failure"}'), '');
  });
  void it('needs the reason alone when GitHub answers no job', () => {
    assert.equal(run('-j 34', 'jobs/34', 'null'), '');
  });
});

void it('holds a rerun behind another command in the line', () => {
  assert.match(refusal('gh run view 12 && gh run rerun 12', failedOnce) ?? '', /looked into/);
});

void describe('the rerun a command asks for', () => {
  void it('is the run, in the repository -R names', () => {
    assert.deepEqual(read('gh run rerun 12 -R acme/common'), { repo: 'acme/common', target: 'runs/12', why: '' });
  });
  void it("is in the folder's own repository when the call names none", () => {
    assert.equal(read('gh run rerun 12')?.repo, '{owner}/{repo}');
  });
  void it('is the job --job= names', () => {
    assert.equal(read('gh run rerun --job=34')?.target, 'jobs/34');
  });
  void it('is read from a gh api call', () => {
    assert.deepEqual(read('gh api -X POST repos/acme/api/actions/runs/56/rerun-failed-jobs'),
      { repo: 'acme/api', target: 'runs/56', why: '' });
  });
  void it('is read from a gh api call that starts every job again', () => {
    assert.equal(read('gh api -X POST /repos/acme/api/actions/jobs/56/rerun')?.target, 'jobs/56');
  });
  void it('takes its reason from RERUN_WHY beside another variable', () => {
    assert.equal(read('RERUN_WHY=known GH_PAGER=cat gh run rerun 12')?.why, 'RERUN_WHY=known');
  });
  void it('is none for a gh api call that only reads the run', () => {
    assert.equal(read('gh api repos/acme/api/actions/runs/56'), null);
  });
  void it('is none for another gh run command', () => {
    assert.equal(read('gh run view 12'), null);
  });
  void it('is none for its help', () => {
    assert.equal(read('gh run rerun --help'), null);
  });
  void it("is none for another program's run rerun", () => {
    assert.equal(read('glab run rerun 12'), null);
  });
});
