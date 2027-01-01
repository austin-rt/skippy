import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import './scope.ts';
import { cleaned, configScopes, decide, problems } from '../hooks/conventional-commits.ts';
import type { HookInput } from '../hooks/lib.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-conventional-')));
fs.writeFileSync(path.join(base, '.agent-workspace'), '');
const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-conventional-out-')));
after(() => {
  for (const folder of [base, outside]) fs.rmSync(folder, { recursive: true, force: true });
});

const git = (folder: string, ...args: string[]): void => {
  const run = spawnSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
};
const repository = (name: string, origin: string, folder = base): string => {
  const repo = path.join(folder, name);
  fs.mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'remote', 'add', 'origin', origin);
  return repo;
};

// two apps' commitlint.config.ts.
const WEB_APP_CONFIG = `import { RuleConfigSeverity, type UserConfig } from '@commitlint/types';

export const PLATFORMS = ['ios', 'android', 'web'];

const config: UserConfig = {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'scope-enum': [RuleConfigSeverity.Error, 'always', PLATFORMS],
    'body-max-line-length': [RuleConfigSeverity.Disabled],
  },
};

export default config;
`;
const api = repository('api', 'git@github.com:acme/api.git');
const webApp = repository('web-app', 'https://github.com/acme/web-app.git');
fs.writeFileSync(path.join(webApp, 'commitlint.config.ts'), WEB_APP_CONFIG);
const elsewhere = repository('reviewer', 'git@github.com:someone/reviewer.git');
const outsideRepo = repository('api', 'git@github.com:acme/api.git', outside);

const TYPES = 'build, chore, ci, docs, feat, fix, perf, refactor, revert, style, test';
const PLATFORMS = ['ios', 'android', 'web'];
// The line git revert writes.
const REVERTS = `This reverts commit ${'0123456789abcdef'.repeat(2)}01234567.`;
const bash = (command: string, cwd = api): HookInput => ({ tool_name: 'Bash', tool_input: { command }, cwd });
const reason = (data: HookInput): string | undefined => decide(data)?.hookSpecificOutput.permissionDecisionReason;
const decision = (data: HookInput): string | undefined => decide(data)?.hookSpecificOutput.permissionDecision;
const UNREAD =
  'skippy/hooks/conventional-commits.ts refused this commit: it cannot read the message, which comes from a pipe or redirect, '
  + 'a process substitution, a file this line writes some other way than cat and a heredoc, or from a variable or substitution the line does not set, so '
  + 'it cannot check that it is a Conventional Commit. Give the message with -m and quoted text, with -F and a file that '
  + "exists, or with -F - or -m \"$(cat <<'EOF' ...)\" and a heredoc.";

void describe('the first line of a message', () => {
  void it('passes a type, an optional scope, an optional ! and a lowercase subject', () => {
    for (const message of ['fix: correct the welcome text', 'feat(api)!: drop the old route', 'docs: wait for it...',
      'refactor: "Quoted" start', 'test: 4 cases', 'chore: ǅ titlecase start']) {
      assert.deepEqual(problems(message, []), [], message);
    }
  });

  void it('refuses a line with no type and colon', () => {
    for (const message of ['update stuff', ': no type', 'fix:no space', '']) {
      assert.deepEqual(problems(message, []), ['its first line does not read <type>: <subject>'], message);
    }
  });

  void it('refuses a type outside the list, in any case', () => {
    assert.deepEqual(problems('feature: add it', []), ['its type feature is not one of the types below']);
    assert.deepEqual(problems('Fix: add it', []), ['its type Fix is not one of the types below']);
  });

  void it('refuses an empty subject', () => {
    assert.ok(problems('fix: ', []).includes('its subject is empty'));
  });

  void it('refuses a subject that starts with a capital letter', () => {
    assert.deepEqual(problems('fix: Correct the welcome text', []), ['its subject starts with a capital letter']);
    assert.deepEqual(problems('fix: Élan', []), ['its subject starts with a capital letter']);
  });

  void it('refuses a full stop at the end, and not an ellipsis', () => {
    assert.deepEqual(problems('fix: correct it.', []), ['its first line ends with a full stop']);
    assert.deepEqual(problems('fix: correct it...', []), []);
  });

  void it('refuses a first line over 100 characters', () => {
    const at100 = `fix: ${'a'.repeat(95)}`;
    assert.deepEqual(problems(at100, []), []);
    assert.deepEqual(problems(`${at100}b`, []), ['its first line is 101 characters long']);
  });

  void it('refuses a first line that starts with a space', () => {
    assert.ok(problems(' fix: x', []).includes('its first line starts with a space'));
  });

  void it('reads the first line only', () => {
    assert.deepEqual(problems('fix: x\n\nBody Line.', []), []);
  });

  void it('holds the scope to the repository list, each part of a list too, and takes no scope', () => {
    for (const message of ['feat(ios): x', 'feat(ios,android): x', 'feat(ios, web): x', 'feat(android/web): x', 'feat: x', 'feat(): x']) {
      assert.deepEqual(problems(message, PLATFORMS), [], message);
    }
    assert.deepEqual(problems('feat(api): x', PLATFORMS), ['its scope api is not one this repository takes']);
    assert.deepEqual(problems('feat(ios,api): x', PLATFORMS), ['its scope ios,api is not one this repository takes']);
    assert.deepEqual(problems('feat(api): x', []), []);
    assert.deepEqual(problems('feat(ui/forms): x', ['ui/forms']), []);
  });

  void it('leaves the messages commitlint ignores unchecked', () => {
    for (const message of ['Merge pull request #3 from acme/x', "Merge branch 'develop' into feat/x", 'Merge branch develop',
      'Merge tag v1.0.0', `Revert "fix: x"\n\n${REVERTS}`, `revert it\n\n${REVERTS}`, `Reapply "x"\n\n${REVERTS}`, 'fixup! fix: x', 'squash! x', 'amend! x',
      'Merged x into y', 'Merged PR 4: x', 'Merge remote-tracking branch origin/develop', 'Automatic merge x',
      'Auto-merged a into b']) {
      assert.deepEqual(problems(message, []), [], message);
    }
  });

  void it('refuses a revert or reapply that does not name the commit it takes back the way git revert does', () => {
    const missing = 'it takes back a commit without the line `This reverts commit <full sha>.` that git revert writes to name it';
    for (const message of ['Revert "fix: x"', 'revert it', 'Reapply "x"', 'revert: x', 'revert(api)!: x',
      'Revert "fix: x"\n\nThis reverts #55.', `Revert "fix: x"\n\nThis reverts commit ${'a'.repeat(39)}.`]) {
      assert.deepEqual(problems(message, []), [missing], message);
    }
    assert.deepEqual(problems('revert: X', []), [missing, 'its subject starts with a capital letter']);
    for (const message of [`Revert "fix: x"\n\n${REVERTS}`, `revert: x\n\n${REVERTS}\n\nWhy it goes.`, 'refactor: revert nothing\n\nbody']) {
      assert.deepEqual(problems(message, []), [], message);
    }
  });

  void it('leaves a message unchecked only for its first line, not a Merge line in its body', () => {
    assert.deepEqual(problems('update stuff\n\nMerge the two helpers into one', []), ['its first line does not read <type>: <subject>']);
  });
});

void describe('the message as git keeps it', () => {
  void it('drops trailing space, blank lines at either end, and runs of blank lines', () => {
    assert.equal(cleaned('\n\nfix: x  \t\r\n\n\n\nbody \n\n'), 'fix: x\n\nbody');
  });

  void it('keeps the space at a line start', () => {
    assert.equal(cleaned(' fix: x'), ' fix: x');
  });
});

void describe("a repository's scopes", () => {
  const config = (name: string, source: string): string => {
    const folder = path.join(base, 'configs', name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'commitlint.config.ts'), source);
    return folder;
  };

  void it("come from a scope-enum that names a list, as web-app's does", () => {
    assert.deepEqual(configScopes(webApp), PLATFORMS);
  });

  void it('come from a scope-enum with the list inline', () => {
    assert.deepEqual(configScopes(config('inline', `rules: { "scope-enum": [2, "always", ["api", "db"]] }`)), ['api', 'db']);
  });

  void it('are none when the rule is off, never, missing or names a list the file does not hold', () => {
    const cases: [name: string, source: string][] = [['off', "'scope-enum': [RuleConfigSeverity.Disabled, 'always', ['a']]"],
      ['zero', "'scope-enum': [0, 'always', ['a']]"], ['never', "'scope-enum': [2, 'never', ['a']]"],
      ['missing', "rules: { 'type-enum': [2, 'always', ['a']] }"], ['unknown', "'scope-enum': [2, 'always', IMPORTED]"]];
    for (const [name, source] of cases) {
      assert.deepEqual(configScopes(config(name, source)), [], name);
    }
  });

  void it('are none when the repository has no commitlint config', () => {
    assert.deepEqual(configScopes(api), []);
  });
});

void describe('a git commit in an acme repository', () => {
  void it('is refused with the format it needs, and a Conventional Commit runs, with nothing installed in the repository', () => {
    assert.equal(fs.existsSync(path.join(api, 'node_modules')), false);
    assert.equal(reason(bash('git commit -m "update stuff"')),
      'skippy/hooks/conventional-commits.ts refused this commit: its message is not a Conventional Commit, as its first line '
      + 'does not read <type>: <subject>. Its first line is `<type>(<scope>)!: <subject>`, such as `fix: correct the welcome '
      + `text\`. The type is one of ${TYPES}. The scope is optional. A ! before the colon marks a breaking change. The `
      + 'subject starts with a lowercase letter and ends with no full stop, and the first line holds at most 100 characters. '
      + 'Make the commit again with the message fixed.');
    assert.equal(decide(bash('git commit -m "fix: correct the welcome text"')), null);
  });

  void it('joins every problem in the reason', () => {
    assert.match(String(reason(bash("git commit -m 'feature: Add it.'"))),
      /as its type feature is not one of the types below, and its subject starts with a capital letter, and its first line ends with a full stop\. /u);
  });

  void it('refuses a hand-written revert that does not name its commit, and runs one that does', () => {
    assert.equal(reason(bash(`git commit -m 'Revert "fix: x"'`)),
      'skippy/hooks/conventional-commits.ts refused this commit: it reverts or reapplies a commit without naming it. Add the line '
      + '`This reverts commit <full sha>.` that git revert writes, with the full sha of the commit it takes back, and make the commit again.');
    assert.match(String(reason(bash("git commit -m 'revert: X'"))), /not a Conventional Commit, as it takes back a commit without the line .*, and its subject starts with a capital letter/u);
    assert.equal(decide(bash(`git commit -m 'Revert "fix: x"' -m '${REVERTS}'`)), null);
  });

  void it('reads the first of several -m as the first line', () => {
    assert.equal(decide(bash("git commit -m 'fix: x' -m 'Body.'")), null);
    assert.equal(decision(bash("git commit -m 'update' -m 'fix: x'")), 'deny');
  });

  void it('reads -m however it is written', () => {
    for (const command of ["git commit -m'update'", "git commit -am 'update'", 'git commit --message=update', 'git commit --message update',
      'git commit -uno -m update', 'git commit -Skey -m update', 'git commit -S -m update', 'git commit -u -m update', 'git commit --date=now -m update', 'git commit -v -m update',
      'git commit -m']) {
      assert.equal(decision(bash(command)), 'deny', command);
    }
  });

  void it('reads past the value of an option that takes the next word', () => {
    for (const command of ["git commit --author -mx -m 'fix: y'", "git commit -t -mx -m 'fix: y'", "git commit --cleanup -mx -m 'fix: y'"]) {
      assert.equal(decide(bash(command)), null, command);
    }
  });

  void it('reads no option after --', () => {
    fs.writeFileSync(path.join(api, 'after-dashes.txt'), 'update stuff\n');
    assert.equal(decide(bash('git commit -- -Fafter-dashes.txt')), null);
  });

  void it('reads a heredoc body that looks like an option as the message', () => {
    assert.equal(decision(bash("git commit -F - <<'EOF'\n--squash=HEAD\nEOF")), 'deny');
  });

  void it('reads the last of several -F files, as git does', () => {
    fs.writeFileSync(path.join(api, 'first.txt'), 'fix: first\n');
    fs.writeFileSync(path.join(api, 'last.txt'), 'update stuff\n');
    assert.equal(decision(bash('git commit -F first.txt -F last.txt')), 'deny');
  });

  void it('reads a -F file, relative to the folder git runs in', () => {
    fs.writeFileSync(path.join(api, 'bad.txt'), 'update stuff\n');
    fs.writeFileSync(path.join(api, 'good.txt'), 'fix: correct it\r\n\r\nBody.\r\n');
    for (const command of ['git commit -F bad.txt', 'git commit --file=bad.txt', 'git commit -Fbad.txt', 'git commit -aF bad.txt',
      `git -C ${api} commit -F bad.txt`]) {
      assert.equal(decision(bash(command, command.includes(' -C ') ? base : api)), 'deny', command);
    }
    assert.equal(decide(bash('git commit -F good.txt')), null);
  });

  void it('runs a commit whose -F file is not there, which git fails on its own', () => {
    assert.equal(decide(bash('git commit -F missing.txt')), null);
  });

  void it('reads a heredoc fed to -F -, piped from cat, or in -m "$(cat <<EOF)"', () => {
    const cases: [command: string, verdict: string | undefined][] = [
      ["git add -A && git commit -F - <<'EOF'\nupdate\nEOF", 'deny'],
      ["git commit -F - <<'EOF'\nfix: correct it\n\nBody.\nEOF", undefined],
      ["cat <<'EOF' | git commit -F -\nupdate\nEOF", 'deny'],
      ["cat <<'EOF' | git commit -F -\nfix: correct it\nEOF", undefined],
      ["cat <<'EOF' | git commit -F /dev/stdin\nupdate\nEOF", 'deny'],
      ["git commit -m \"$(cat <<'EOF'\nupdate stuff\n\nBody.\nEOF\n)\"", 'deny'],
      ["git commit -m \"$(cat <<'EOF'\nfix: correct it\n\nBody.\nEOF\n)\"", undefined],
    ];
    for (const [command, verdict] of cases) {
      assert.equal(decision(bash(command)), verdict, command);
    }
  });

  void it('reads a variable the line sets, and a heredoc whose tabs <<- strips', () => {
    assert.equal(decide(bash('MSG="fix: x"; git commit -m "$MSG"')), null);
    assert.equal(decide(bash("git commit -F - <<-'EOF'\n\tfix: correct it\n\tEOF")), null);
  });

  void it('reads a message file from the heredoc the line writes it with, not from the file as it stands', () => {
    fs.writeFileSync(path.join(api, 'written.txt'), 'fix: an old message\n');
    assert.equal(decision(bash("cat > written.txt <<'EOF'\nupdate\nEOF\ngit commit -F written.txt")), 'deny');
    assert.equal(decide(bash("cat > fresh.txt <<'EOF'\nfix: x\nEOF\ngit commit -F fresh.txt")), null);
  });

  void it('reads that heredoc whichever way the line writes the whole output to the file', () => {
    for (const write of ['>| clobbered.txt', '>|clobbered.txt', '&> clobbered.txt', '&>clobbered.txt', '>& clobbered.txt', '>&clobbered.txt']) {
      assert.equal(decide(bash(`cat ${write} <<'EOF'\nfix: x\nEOF\ngit commit -F clobbered.txt`)), null, write);
    }
  });

  void it('reads only a heredoc a bare cat writes or pipes, since another command or operand changes what git gets', () => {
    fs.writeFileSync(path.join(api, 'fed.txt'), 'fix: correct it\n');
    assert.equal(decide(bash("git commit -F /dev/fd/0 <<'EOF'\nfix: correct it\nEOF")), null);
    assert.equal(decide(bash("cat 2>/dev/null > piped.txt <<'EOF'\nfix: x\nEOF\ngit commit -F piped.txt")), null);
    for (const command of ['git commit -F - <<< "fix: correct it"', 'git commit -F - < fed.txt', 'cat < fed.txt | git commit -F -',
      "cat fed.txt <<'EOF' | git commit -F -\nfix: x\nEOF", "printf 'Bad' > out.txt <<'EOF'\nfix: x\nEOF\ngit commit -F out.txt",
      "cat fed.txt > out.txt <<'EOF'\nfix: x\nEOF\ngit commit -F out.txt", "cat >> fed.txt <<'EOF'\nfix: x\nEOF\ngit commit -F fed.txt", 'cat > out.txt\ngit commit -F out.txt',
      "sort > out.txt <<'EOF'\nfix: x\nEOF\ngit commit -F out.txt", "cat >>fed.txt <<'EOF'\nfix: x\nEOF\ngit commit -F fed.txt"]) {
      assert.equal(reason(bash(command)), UNREAD, command);
    }
  });

  void it('refuses a message it cannot read, from a pipe or a file the line writes without a heredoc', () => {
    if (!fs.existsSync(path.join(api, 'a-pipe'))) assert.equal(spawnSync('mkfifo', [path.join(api, 'a-pipe')]).status, 0);
    for (const command of ["printf 'fix: x' | git commit -F -", 'git commit -F -', "cat m.txt | git commit -F -",
      "printf 'fix: x' > m.txt; git commit -F m.txt", `git commit -m "$(printf 'fix: x')"`, 'git commit -m "$MSG"',
      "git commit -m $'fix: x\\n\\nbody'", "echo 'fix: x' | git commit -F /dev/fd/0", 'git commit -F <(echo update)',
      'git commit -F - <', 'git commit -F a-pipe']) {
      assert.equal(reason(bash(command)), UNREAD, command);
    }
  });

  void it('runs a commit that writes no new message', () => {
    for (const command of ['git commit --amend --no-edit', 'git commit', 'git commit --no-edit', 'git commit -C HEAD',
      'git commit -c HEAD', 'git commit --reuse-message=HEAD', 'git commit --fixup HEAD', 'git commit --squash=HEAD -m more',
      "git commit -m \"Merge branch 'develop' into feat/x\"", 'git status', 'time ls']) {
      assert.equal(decide(bash(command)), null, command);
    }
  });

  void it('follows cd and git -C to the repository it commits in', () => {
    assert.equal(decision(bash(`cd ${api} && git commit -m update`, base)), 'deny');
    assert.equal(decide(bash(`cd ${elsewhere} && git commit -m update`, base)), null);
  });

  void it('holds a repository with a commitlint config to its scopes', () => {
    assert.match(String(reason(bash("git commit -m 'feat(api): x'", webApp))),
      /as its scope api is not one this repository takes\. .*This repository's commitlint\.config\.ts takes the scope ios, android, web, or several joined by commas, or none with no parentheses\. /u);
    for (const command of ["git commit -m 'feat(ios): x'", "git commit -m 'fix(ios,android): x'", "git commit -m 'fix: x'"]) {
      assert.equal(decide(bash(command, webApp)), null, command);
    }
    assert.equal(decide(bash("git commit -m 'feat(api): x'")), null);
  });

  void it("reads the scopes from a worktree's own checkout", () => {
    git(webApp, 'add', 'commitlint.config.ts');
    git(webApp, 'commit', '-q', '-m', 'chore: config');
    const tree = path.join(base, 'web-app-tree');
    git(webApp, 'worktree', 'add', '-q', tree);
    assert.equal(decision(bash("git commit -m 'feat(api): x'", tree)), 'deny');
    assert.equal(decide(bash("git commit -m 'feat(web): x'", tree)), null);
  });
});

void describe('a commit this hook leaves alone', () => {
  void it('runs in a repository whose origin is outside acme, or in no repository', () => {
    assert.equal(decide(bash('git commit -m update', elsewhere)), null);
    assert.equal(decide(bash('git commit -m update', path.join(base, 'configs')))?.hookSpecificOutput, undefined);
  });

  void it('runs outside an acme workspace', () => {
    assert.equal(decide(bash('git commit -m update', outsideRepo)), null);
  });

  void it('gives no decision on a call that is not Bash or holds no command', () => {
    assert.equal(decide({}), null);
    assert.equal(decide({ tool_name: 'mcp__github__push_files', tool_input: { message: 'update' }, cwd: api }), null);
    assert.equal(decide({ tool_name: 'Bash', cwd: api }), null);
  });
});

