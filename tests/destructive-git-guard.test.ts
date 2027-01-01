import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import './scope.ts';
import { commitSkipsHooks, decide, refusal } from '../hooks/destructive-git-guard.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-git-guard-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
const repo = path.join(base, 'api');
fs.mkdirSync(repo);
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-git-guard-out-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

const decision = (command: string, tool = 'Bash', cwd = repo): string | undefined =>
  decide({ tool_name: tool, tool_input: { command }, cwd })?.hookSpecificOutput.permissionDecision;

void describe('force pushes', () => {
  void it('refuses a force push in every spelling and quotes it', () => {
    for (const command of ['git push -f', 'git push --force origin main', 'git push origin +main', 'git push -uf origin x',
      'git status; git push --force', 'git --git-dir x push --force', 'git -C "work tree" push -f',
      "git -c 'user.name=A B' push --force", 'git -C "repo\\" dir" push -f', 'sudo git push -f',
      'GIT_TRACE=1 git push --force=main', 'git push -f "unclosed', 'git status # check\ngit push -f', '! git push -f',
      'git push -fu origin x', 'git push -qf', '/usr/bin/git push -f', "git push --force='a\rb'"]) {
      assert.equal(decision(command), 'deny', command);
    }
    assert.equal(refusal('git status && git push -f origin x'), 'skippy/hooks/destructive-git-guard.ts denied the force push ' +
      '`git push -f origin x`. Use git push --force-with-lease if history must change. If this is not a force push, fix the ' +
      'hook at its source, hooks/destructive-git-guard.ts in austin-rt/skippy.');
  });

  void it("reads past each of git's global options that take a value", () => {
    for (const option of ['-C x', '-c a=b', '--git-dir x', '--work-tree x', '--namespace x', '--super-prefix x', '--config-env a=B',
      '--attr-source x']) {
      assert.equal(decision(`git ${option} push -f`), 'deny', option);
    }
  });

  void it('refuses a force push behind a redirect', () => {
    for (const command of ['2>/dev/null git push -f', '2>&1 git push -f', '>| log git push -f']) {
      assert.equal(decision(command), 'deny', command);
    }
  });

  void it('refuses a force push after a shell keyword', () => {
    for (const command of ['if true; then git push -f; fi', 'for b in a b; do git push --force origin $b; done',
      'while true; do git push -f; done', 'until false; do git push -f; done', 'if false; then true; else git push -f; fi',
      'if false; then true; elif true; then git push -f; fi', '{ git push -f; }', 'if git push -f; then true; fi', 'then ! git push -f']) {
      assert.equal(decision(command), 'deny', command);
    }
  });

  void it('lets a force push named inside quotes run', () => {
    for (const command of ['git commit -m "allow git push -f; reset"', "echo 'git push --force' | tee note", 'git log --grep=-f']) {
      assert.equal(decision(command), undefined, command);
    }
  });

  void it('lets --force-with-lease and every other git command run', () => {
    for (const command of ['git push --force-with-lease', 'git push --force-with-lease=main origin main', 'git push origin main',
      'git reset --hard', 'git clean -fd', 'git branch -D old', 'git checkout -- a.ts', 'git restore a.ts', 'git stash drop',
      'git -c core.pager=cat status']) {
      assert.equal(decision(command), undefined, command);
    }
  });

  void it('reads an option of a later command as not git\'s', () => {
    for (const command of ['git push -q; gh api x -f body=y', 'git push origin main && rm -f x', 'git push | grep -f x y',
      'git push origin fix/311-unreadable-file', 'cf push -f manifest.yml']) {
      assert.equal(decision(command), undefined, command);
    }
  });
});

void describe('skipped git hooks', () => {
  void it('refuses a commit or push that skips the hooks, and quotes it', () => {
    for (const command of ['git commit --no-verify -m x', 'git commit -n -m x', 'git commit -anm x', 'git commit -am x -n',
      'git commit -nuno -m x', 'git push --no-verify', 'git push origin main --no-verify', 'cd repo && git commit -qn -m x',
      'git -c core.hooksPath=/dev/null commit -m x', 'git -c core.hookspath=x push', 'git commit -mfix -n',
      "git -c 'core.hooksPath=a\nb' commit -m x"]) {
      assert.equal(decision(command), 'deny', command);
    }
    assert.equal(refusal('git commit -n -m x'), "skippy/hooks/destructive-git-guard.ts denied `git commit -n -m x`: it skips the " +
      "repository's git hooks. Run it without that and fix what the hook reports. If it does not skip them, fix the hook at " +
      'its source, hooks/destructive-git-guard.ts in austin-rt/skippy.');
  });

  void it('reads the value of each commit option that takes one as no option', () => {
    for (const option of ['-m', '-F', '-C', '-c', '-t', '--message', '--file', '--author', '--date', '--reuse-message',
      '--reedit-message', '--fixup', '--squash', '--template', '--cleanup', '--trailer', '--pathspec-from-file']) {
      assert.equal(decision(`git commit ${option} -n`), undefined, option);
    }
    assert.equal(decision('git commit -Fnotes.txt'), undefined);
  });

  void it('lets a value or another command that only holds --no-verify run', () => {
    for (const command of ['git commit -m "--no-verify"', 'git commit -m -n', 'git commit -mn', 'git commit --author -n',
      'git commit -- -n', 'git push -n', 'git commit -uno -m x', 'git commit -unormal -m x', 'git commit -Snkey -m x',
      'git -c core.hooksPath=x status', 'git -c alias.core.hooksPath=x commit -m x', "git commit -m 'core.hooksPath=x'", 'git commit -m x', 'echo "git commit --no-verify"', 'git commit index.ts -m x',
      'git commit --no-edit', 'git commit --signoff -m x']) {
      assert.equal(decision(command), undefined, command);
    }
  });

  void it('reads a value letter in the middle of a cluster as taking the rest of the word', () => {
    assert.equal(commitSkipsHooks(['-mnx']), false);
    assert.equal(commitSkipsHooks(['-am', '-n']), false);
  });
});

void describe('what the guard reads', () => {
  void it('checks Bash only', () => {
    assert.equal(decision('git push -f', 'Read'), undefined);
  });

  void it('gives no decision outside a workspace, and refuses in the workspace folder itself', () => {
    assert.equal(decision('git push -f', 'Bash', outside), undefined);
    assert.equal(decision('git push -f', 'Bash', base), 'deny');
    const before = process.cwd();
    process.chdir(base);
    try {
      assert.equal(decide({ tool_name: 'Bash', tool_input: { command: 'git push -f' } })?.hookSpecificOutput.permissionDecision, 'deny');
    } finally {
      process.chdir(before);
    }
    assert.equal(decision('git -C'), undefined);
    assert.equal(decision('git --no-pager push --force'), 'deny');
    assert.equal(decision('A=1; git push -f'), 'deny');
    assert.equal(decision("git push origin '+a\rb'"), 'deny');
    assert.equal(decision('time make && git push -f'), 'deny');
  });
});
