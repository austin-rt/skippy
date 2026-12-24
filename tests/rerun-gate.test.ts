// The rerun gate: a failed run starts again only once the call says what failed, why and how that is known, and after a
// second failure only with the issue or pull request that holds the cause.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { decide, rerunOf, type Rerun, type Tried } from '../hooks/rerun-gate.ts';
import { expanded } from '../hooks/shell-words.ts';

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-gate-'));
fs.writeFileSync(path.join(workspace, '.agent-workspace'), '');
const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'rerun-gate-outside-'));
after(() => {
  for (const folder of [workspace, outside]) fs.rmSync(folder, { recursive: true });
});

const WHY = 'RERUN_WHY="search story: slowness: the runner read 97% CPU while it waited"';
const failedOnce: Tried = { attempt: 1, conclusion: 'failure' };
const failedTwice: Tried = { attempt: 2, conclusion: 'failure' };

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
  void it('starts again once the evidence names the issue that holds the cause by repository and number', () => {
    assert.equal(refusal('RERUN_WHY="search story: broken code: filed as common#1" gh run rerun 12', failedTwice), null);
  });
  void it('starts again once the evidence links the pull request that fixes the cause', () => {
    assert.equal(refusal('RERUN_WHY="search story: broken code: https://github.com/acme/common/pull/2" gh run rerun 12', failedTwice), null);
  });
});

void describe('what the gate leaves alone', () => {
  void it('lets a run that passed start again', () => {
    assert.equal(refusal('gh run rerun 12', { attempt: 2, conclusion: 'success' }), null);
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

void describe('the hook as a command', () => {
  const bin = path.join(workspace, 'bin');
  fs.mkdirSync(bin);
  /** What the hook prints for a rerun when gh answers every call with this. */
  const run = (answer: string): string => {
    // gh answers only for the job the command names.
    fs.writeFileSync(path.join(bin, 'gh'),
      `#!/bin/sh\n[ "$*" = "api repos/acme/common/actions/jobs/34" ] || exit 1\necho '${answer}'\n`, { mode: 0o755 });
    return execFileSync(process.execPath, [path.join(import.meta.dirname, '../hooks/rerun-gate.ts')], {
      encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${String(process.env['PATH'])}` },
      input: JSON.stringify({ tool_name: 'Bash', cwd: workspace, tool_input: { command: `${WHY} gh run rerun -j 34 --repo acme/common` } }),
    });
  };
  void it("reads from GitHub how many times the job's run was tried", () => {
    assert.match(run('{"run_attempt": 3, "conclusion": "failure"}'), /has failed 3 times/);
  });
  void it('needs the reason alone when GitHub answers no job', () => {
    assert.equal(run('null'), '');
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
