import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decide, DROP, handle, HOOK, OVERFLOW, pathValues, projectRepository, repositoryOf, STATE_DIR_NAME } from '../hooks/repo-rules.ts';
import { run } from './scope.ts';
import { configure, DEFAULTS, type HookInput } from '../hooks/lib.ts';

const ENTRY = fileURLToPath(new URL('../hooks/repo-rules.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-repo-rules-')));
const workspace = path.join(base, 'work');
const tmp = path.join(base, 'tmp');
const outside = path.join(base, 'elsewhere');
const home = path.join(base, 'home');
for (const folder of [workspace, tmp, outside, home]) fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(workspace, '.agent-workspace'), '');
const RULES: [string, string | null][] = [['api', 'api rule one'], ['web-app', 'web-app rule'], ['web-app-native', 'native rule'], ['postgres', null]];
const ENV = { TMPDIR: process.env['TMPDIR'], HOME: process.env['HOME'] };
process.env['TMPDIR'] = tmp;
process.env['HOME'] = home;
after(() => {
  process.env['TMPDIR'] = ENV.TMPDIR;
  process.env['HOME'] = ENV.HOME;
  fs.rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
  fs.rmSync(path.join(tmp, STATE_DIR_NAME), { recursive: true, force: true });
  for (const name of fs.readdirSync(workspace)) if (name !== '.agent-workspace') fs.rmSync(path.join(workspace, name), { recursive: true, force: true });
  for (const [repo, rules] of RULES) {
    fs.mkdirSync(path.join(workspace, repo, '.git'), { recursive: true });
    if (rules !== null) fs.writeFileSync(path.join(workspace, repo, 'AGENTS.md'), rules);
  }
  fs.mkdirSync(path.join(workspace, 'plugin'));
});

const at = (...parts: string[]): string => path.join(workspace, ...parts);
const call = (tool: string, toolInput: Record<string, unknown>, extra: Partial<HookInput> = {}) =>
  decide({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: tool, tool_input: toolInput, cwd: workspace, ...extra });
const decision = (result: ReturnType<typeof decide>): string | undefined => result?.hookSpecificOutput.permissionDecision;
const context = (result: ReturnType<typeof decide>): string => String(result?.hookSpecificOutput.additionalContext);
const read = (file: string, extra: Partial<HookInput> = {}) => call('Read', { file_path: file }, extra);
const event = (name: string, extra: Partial<HookInput> = {}) => handle({ hook_event_name: name, session_id: 's1', cwd: workspace, ...extra });

void describe('the first call into a repository', () => {
  void it('is held with its rules, and the next call into it runs', () => {
    const held = `${HOOK} held this Read call to give you the rules of api first, in the context it attached to this call. A ` +
      "repository's rules apply to work in that repository only. Make the call again.";
    const first = read(at('api', 'src', 'a.ts'));
    assert.equal(first?.hookSpecificOutput.permissionDecisionReason, held);
    assert.equal(context(first), `${OVERFLOW}${held}\n\n--- api/AGENTS.md ---\napi rule one`);
    assert.equal(read(at('api', 'b.ts')), null);
  });

  void it('gives a second repository its own rules only', () => {
    read(at('api', 'a.ts'));
    const reason = context(read(at('web-app', 'a.ts')));
    assert.ok(reason.includes('web-app rule'));
    assert.ok(!reason.includes('api rule one'));
  });

  void it('runs in a repository with no rules file, and reads CLAUDE.md where there is no AGENTS.md', () => {
    assert.equal(read(at('postgres', 'x.sql')), null);
    fs.writeFileSync(at('postgres', 'CLAUDE.md'), 'postgres rule');
    fs.rmSync(path.join(tmp, STATE_DIR_NAME), { recursive: true });
    assert.ok(context(read(at('postgres', 'x.sql'))).includes('--- postgres/CLAUDE.md ---\npostgres rule'));
  });

  void it('gives only the rules a repository has, beside one that has none', () => {
    const reason = context(call('Bash', { command: 'ls postgres api' }));
    assert.ok(reason.includes('api rule one'));
    assert.ok(!reason.includes('postgres/'));
  });

  void it('is a clone: a workspace folder that is not one belongs to no repository', () => {
    fs.writeFileSync(at('plugin', 'AGENTS.md'), 'plugin rule');
    assert.equal(read(at('plugin', 'hooks.json')), null);
    assert.equal(read(workspace), null);
  });
});

void describe('what a call touches', () => {
  void it('reads a Bash word that names a repository or a path, and not one inside a quoted message', () => {
    assert.ok(context(call('Bash', { command: 'git -C api status' })).includes('api rule one'));
    assert.equal(call('Bash', { command: "git commit -m 'fix web-app login'" }), null);
    assert.ok(context(call('Bash', { command: 'cat ./web-app/x' })).includes('web-app rule'));
  });

  void it("reads the session's folder inside a repository", () => {
    assert.equal(decision(call('Bash', { command: 'ls' }, { cwd: at('api') })), 'deny');
  });

  void it('reads a Glob pattern, and not a Grep pattern or a field that is not a path', () => {
    assert.equal(decision(call('Grep', { pattern: 'api/handler' })), undefined);
    assert.equal(call('Write', { file_path: at('plugin', 'x.md'), content: at('api', 'a.ts') }), null);
    assert.equal(decision(call('Glob', { pattern: 'api/**/*.ts' })), 'deny');
    assert.equal(call('Glob', { pattern: '' }), null);
  });

  void it('reads a path under a home folder', () => {
    fs.symlinkSync(at('api'), path.join(home, 'api-link'));
    assert.equal(decision(read('~/api-link/a.ts')), 'deny');
  });

  void it('maps a codebase-memory project name to the longest repository it names', () => {
    const project = `${workspace.replace(/^\/+/u, '').replaceAll('/', '-')}-web-app-native`;
    const reason = context(call('mcp__codebase-memory__search_code', { project, pattern: 'x' }));
    assert.ok(reason.includes('native rule'));
    assert.ok(!reason.includes('web-app rule'));
    assert.equal(projectRepository(project, workspace, new Set(['web-app-native', 'web-app'])), 'web-app-native');
    assert.equal(projectRepository('other-web-app', workspace, new Set(['web-app'])), null);
    assert.equal(projectRepository(`${workspace.slice(1).replaceAll('/', '-')}-nothing`, workspace, new Set(['web-app'])), null);
  });

  void it('touches the repository Serena was pointed at, by path or by name, and nothing before', () => {
    assert.equal(call('mcp__serena__find_symbol', { name_path: 'x' }), null);
    call('mcp__serena__activate_project', { project: at('api') });
    call('Bash', { command: 'ls' });
    read(at('web-app', 'a.ts'));
    assert.equal(call('mcp__serena__find_symbol', { name_path: 'x' }), null);
    event('SessionStart', { source: 'compact' });
    assert.ok(context(call('mcp__serena__find_symbol', { name_path: 'x' })).includes('api rule one'));
    assert.equal(decision(call('mcp__serena__activate_project', { project: 'web-app-native' })), 'deny');
    call('mcp__serena__activate_project', { project: 'not-a-repo' });
    assert.equal(call('mcp__serena__find_symbol', { name_path: 'x' }), null);
  });

  void it('counts a worktree outside the workspace as its repository, and a plain .git file as none', () => {
    const worktree = path.join(base, 'cache', 'api-12');
    fs.mkdirSync(path.join(worktree, 'src'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${workspace}/api/.git/worktrees/api-12\n`);
    assert.ok(context(read(path.join(worktree, 'src', 'a.ts'))).includes('api rule one'));
    fs.writeFileSync(path.join(worktree, '.git'), 'not a pointer\n');
    assert.equal(repositoryOf(path.join(worktree, 'src', 'a.ts'), workspace, new Set(['api'])), null);
    assert.equal(repositoryOf(path.join(outside, 'a', 'b'), workspace, new Set(['api'])), null);
  });

  void it("reads each file a Codex patch changes", () => {
    const patch = '*** Begin Patch\n*** Update File: api/src/a.ts\n@@\n-a\n+b\n*** Add File: web-app/b.ts\n+c\n*** End Patch\n';
    const result = call('apply_patch', { command: patch });
    assert.equal(decision(result), 'deny');
    assert.ok(context(result).includes('api rule one'));
    assert.ok(context(result).includes('web-app rule'));
  });

  void it('finds paths in nested fields and lists, and only under a path key', () => {
    assert.deepEqual(pathValues({ a: { file_path: 'x', paths: ['y', 'z', 1], content: 'w' }, root: '', ROOT: 'r' }), ['x', 'y', 'z', 'r']);
  });
});

void describe('a workspace that is itself a clone', () => {
  const worktree = path.join(base, 'cache', 'work-7');
  beforeEach(() => {
    fs.mkdirSync(at('.git', 'worktrees', 'work-7'), { recursive: true });
    fs.mkdirSync(at('apps', 'shop', 'src'), { recursive: true });
    fs.writeFileSync(at('AGENTS.md'), 'root rule');
    fs.writeFileSync(at('apps', 'shop', 'AGENTS.md'), 'shop rule');
    fs.mkdirSync(path.join(worktree, 'apps', 'shop'), { recursive: true });
    fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${at('.git', 'worktrees', 'work-7')}\n`);
  });

  void it('gives a folder of its own the rules that folder holds', () => {
    assert.ok(context(read(at('apps', 'shop', 'src', 'a.ts'))).includes('--- apps/shop/AGENTS.md ---\nshop rule'));
  });

  void it('gives nothing for a folder with no rules of its own, since the session already has the root rules', () => {
    assert.equal(read(at('apps', 'other', 'a.ts')), null);
  });

  void it('gives a clone inside it that clone alone', () => {
    fs.mkdirSync(at('api', 'apps', 'shop'), { recursive: true });
    fs.writeFileSync(at('api', 'apps', 'shop', 'AGENTS.md'), 'inner rule');
    assert.ok(context(read(at('api', 'apps', 'shop', 'a.ts'))).endsWith('--- api/AGENTS.md ---\napi rule one'));
  });

  void it("gives the same folder's rules in a worktree of it", () => {
    assert.ok(context(read(path.join(worktree, 'apps', 'shop', 'a.ts'))).includes('shop rule'));
  });

  void it('reads the file a Serena call names in the project it was pointed at', () => {
    assert.equal(call('mcp__serena__activate_project', { project: worktree }), null);
    assert.ok(context(call('mcp__serena__find_symbol', { name_path: 'x', relative_path: 'apps/shop/a.ts' })).includes('shop rule'));
  });
});

void describe('rules it cannot read', () => {
  void it('hold every call into that repository, beside the rules it can read', () => {
    fs.writeFileSync(at('api', 'AGENTS.md'), Buffer.from([0xff, 0xfe, 0xfa]));
    const first = call('Bash', { command: 'ls web-app api' });
    assert.match(String(first?.hookSpecificOutput.permissionDecisionReason), /^skippy\/hooks\/repo-rules\.ts denied this Bash call: it could not read the rules of api \(/u);
    assert.ok(context(first).includes('web-app rule'));
    assert.equal(decision(read(at('api', 'a.ts'))), 'deny');
  });

  void it('put the way to the rest of long rules before them', () => {
    fs.writeFileSync(at('api', 'AGENTS.md'), 'x'.repeat(12000));
    assert.ok(context(read(at('api', 'a.ts'))).startsWith('If this context is cut off'));
  });
});

void describe('around a compaction and the end of a session', () => {
  void it('asks the summary to drop the rules it gave, and says nothing when it gave none', () => {
    assert.deepEqual(event('PreCompact', { trigger: 'auto' }), {});
    read(at('api', 'a.ts'));
    read(at('web-app', 'a.ts'));
    assert.deepEqual(event('PreCompact', { trigger: 'auto' }), { stdout: `${DROP('api, web-app')}\n` });
  });

  void it('gives the rules again after a compaction, and not after another kind of start', () => {
    read(at('api', 'a.ts'));
    event('SessionStart', { source: 'resume' });
    assert.equal(read(at('api', 'a.ts')), null);
    event('SessionStart', { source: 'compact' });
    assert.equal(decision(read(at('api', 'a.ts'))), 'deny');
  });

  void it('keeps a record per subagent, and removes them all at the end of the session', () => {
    read(at('api', 'a.ts'));
    assert.equal(decision(read(at('api', 'a.ts'), { agent_id: 'a1' })), 'deny');
    event('SessionEnd');
    assert.deepEqual(fs.readdirSync(path.join(tmp, STATE_DIR_NAME)), []);
    assert.deepEqual(event('Notification'), {});
  });

  void it('gives no decision outside a workspace', () => {
    assert.equal(read(at('api', 'a.ts'), { cwd: outside }), null);
    assert.deepEqual(event('PreCompact', { cwd: outside }), {});
    assert.equal(decide({ tool_name: 'Read', tool_input: { file_path: at('api', 'a.ts') } }), null);
    assert.equal(decide({ cwd: workspace }), null);
    assert.deepEqual(handle({ hook_event_name: 'Notification' }), {});
  });

  void it('gives a lone checkout the settings name its rules, and nothing to another checkout', () => {
    const clone = (name: string, origin: string): string => {
      const folder = path.join(outside, name);
      fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
      spawnSync('git', ['init', '-q', folder]);
      spawnSync('git', ['-C', folder, 'remote', 'add', 'origin', origin]);
      fs.writeFileSync(path.join(folder, 'AGENTS.md'), `${name} own rule`);
      return folder;
    };
    const own = clone('workflows', 'git@github.com:acme/workflows.git');
    const other = clone('site', 'git@github.com:other/site.git');
    try {
      assert.equal(read(path.join(own, 'src', 'a.ts'), { cwd: path.join(own, 'src') }), null);
      configure({ outside: (data) => data.cwd?.startsWith(own) ?? false, checkout: (data) => (data.cwd?.startsWith(own) === true ? data.cwd : undefined) });
      const held = read(path.join(own, 'src', 'a.ts'), { cwd: path.join(own, 'src') });
      assert.equal(decision(held), 'deny');
      assert.ok(context(held).includes('workflows own rule'));
      assert.equal(read(path.join(other, 'AGENTS.md'), { cwd: other }), null);
    } finally {
      configure({ outside: DEFAULTS.outside, checkout: DEFAULTS.checkout });
    }
  });
});

void describe('through run.ts and the hook command', () => {
  void it('attaches the rules through run.ts beside another hook that denies', () => {
    const result = run({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash', cwd: at('api'),
      tool_input: { command: 'git push --force' } });
    assert.equal(decision(result), 'deny');
    assert.ok(context(result).includes('api rule one'));
  });

  void it('reads the process folder when the call names none', () => {
    const before = process.cwd();
    process.chdir(at('api'));
    try {
      assert.equal(decision(decide({ hook_event_name: 'PreToolUse', session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' } })), 'deny');
    } finally {
      process.chdir(before);
    }
  });

  void it('prints the summary note from the hook command', () => {
    read(at('api', 'a.ts'));
    const done = spawnSync('node', [ENTRY], { input: JSON.stringify({ hook_event_name: 'PreCompact', session_id: 's1', cwd: workspace }),
      encoding: 'utf8', env: { ...process.env, TMPDIR: tmp } });
    assert.deepEqual([done.status, done.stdout], [0, `${DROP('api')}\n`]);
  });
});
