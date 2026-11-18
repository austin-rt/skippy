import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bashTargets, decide, patchTargets, refused, targets } from '../hooks/typescript-only.ts';
import { statePath } from '../hooks/lib.ts';

// The person's own git config can ignore node_modules or dist everywhere, which would hide what the hook decides.
process.env['GIT_CONFIG_GLOBAL'] = '/dev/null';
process.env['GIT_CONFIG_NOSYSTEM'] = '1';
const HOOK = fileURLToPath(new URL('../hooks/typescript-only.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-typescript-only-')));
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

/** A workspace folder holding a repository with the given origin, which ignores ignored/. */
function workspace(name: string, origin: string): string {
  const dir = path.join(base, name);
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(dir, '.agent-workspace'), '');
  spawnSync('git', ['init', '-q', repo]);
  spawnSync('git', ['-C', repo, 'remote', 'add', 'origin', origin]);
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored/\n');
  fs.writeFileSync(path.join(repo, 'old.py'), '');
  return dir;
}

const folder = workspace('folder', 'git@github.com:acme/api.git');
const repo = path.join(folder, 'repo');
const elsewhere = workspace('elsewhere', 'https://github.com/someone/acme-notes.git');

void describe('bashTargets', () => {
  void it('reads a redirect target that follows the > as its own word', () => {
    assert.deepEqual(bashTargets('echo x > a.py', '/w'), ['/w/a.py']);
  });

  void it('reads an append redirect target joined to the >>', () => {
    assert.deepEqual(bashTargets('echo x >>b.js', '/w'), ['/w/b.js']);
  });

  void it('takes a redirect to a file descriptor for no file', () => {
    assert.deepEqual(bashTargets('make 2>&1', '/w'), []);
  });

  void it('takes a > with nothing after it for no file', () => {
    assert.deepEqual(bashTargets('echo x >', '/w'), []);
  });

  void it('reads every file tee writes, past its options', () => {
    assert.deepEqual(bashTargets('tee -a c.py d.py', '/w'), ['/w/c.py', '/w/d.py']);
  });

  void it('reads every file touch makes', () => {
    assert.deepEqual(bashTargets('touch e.py f.py', '/w'), ['/w/e.py', '/w/f.py']);
  });

  void it('reads the destination of a cp past a runner', () => {
    assert.deepEqual(bashTargets('sudo cp src.ts f.py', '/w'), ['/w/f.py']);
  });

  void it('reads where mv puts a file moved into a folder', () => {
    assert.deepEqual(bashTargets('mv x/a.py repo', folder), [path.join(repo, 'a.py')]);
  });

  void it('reads no file from a cp with no operands', () => {
    assert.deepEqual(bashTargets('cp -r', '/w'), []);
  });

  void it('reads a file after a cd from the folder the cd moved to', () => {
    assert.deepEqual(bashTargets('cd /x && touch a.py; cd sub; echo > b.py', '/w'), ['/x/a.py', '/x/sub/b.py']);
  });

  void it('reads no cd that a subshell or a substitution holds, which moves nothing after it', () => {
    assert.deepEqual([bashTargets('(cd /tmp; true); touch a.py', '/w'), bashTargets('x=$(cd /tmp && pwd); touch a.py', '/w'),
      bashTargets('x=`cd /tmp`; touch a.py', '/w'), bashTargets('(true; cd /tmp); touch a.py', '/w')],
    [['/w/a.py'], ['/w/a.py'], ['/w/a.py'], ['/w/a.py']]);
  });

  void it('reads no cd after a semicolon inside backticks', () => {
    assert.deepEqual(bashTargets('x=`true; cd /tmp`; touch a.py', '/w'), ['/w/a.py']);
  });

  void it('follows no cd on a line with a cd that takes an option, such as cd - or cd -P', () => {
    assert.deepEqual([bashTargets('cd /tmp && cd - && touch a.py', '/w'), bashTargets('cd -P /x && touch a.py', '/w')],
      [['/w/a.py'], ['/w/a.py']]);
  });

  void it('follows a top-level cd after a closed substitution', () => {
    assert.deepEqual(bashTargets('x=`date`; cd /tmp && touch t.py', '/w'), ['/tmp/t.py']);
  });

  void it('reads no cd that a shell string or a heredoc runs, which moves nothing after it', () => {
    assert.deepEqual([bashTargets("bash -c 'cd /tmp'; touch a.py", '/w'), bashTargets('sh <<EOF\ncd /tmp\nEOF\ntouch a.py', '/w')],
      [['/w/a.py'], ['/w/a.py']]);
  });

  void it('reads a cd with no folder as the home folder', () => {
    assert.deepEqual(bashTargets('cd; touch a.py', '/w'), [path.join(os.homedir(), 'a.py')]);
  });

  void it('reads no file from a runner that runs no writer', () => {
    assert.deepEqual(bashTargets('sudo ls', '/w'), []);
  });

  void it('reads no file a command only reads', () => {
    assert.deepEqual(bashTargets('cat a.py', '/w'), []);
  });
});

void describe('patchTargets', () => {
  void it('reads the files a patch adds or moves a file to, not those it updates', () => {
    const patch = '*** Begin Patch\n*** Add File: a.py\n+x\n*** Update File: b.py\n*** Move to: c.js\n*** End Patch';
    assert.deepEqual(patchTargets(patch, '/w'), ['/w/a.py', '/w/c.js']);
  });
});

void describe('targets', () => {
  void it('reads the file a Write names', () => {
    assert.deepEqual(targets({ tool_name: 'Write', tool_input: { file_path: 'a.py' }, cwd: '/w' }), ['/w/a.py']);
  });

  void it('reads the file an Edit or a MultiEdit names, which either makes when it is missing', () => {
    const named = (tool: string): string[] => targets({ tool_name: tool, tool_input: { file_path: 'a.py' }, cwd: '/w' });
    assert.deepEqual([...named('Edit'), ...named('MultiEdit')], ['/w/a.py', '/w/a.py']);
  });

  void it('reads a Write from the process folder when the input has none', () => {
    assert.deepEqual(targets({ tool_name: 'Write', tool_input: { file_path: 'a.py' } }), [path.resolve('a.py')]);
  });

  void it('reads the files a Bash command writes', () => {
    assert.deepEqual(targets({ tool_name: 'Bash', tool_input: { command: 'touch a.py' }, cwd: '/w' }), ['/w/a.py']);
  });

  void it('reads no file from a Bash call with no command', () => {
    assert.deepEqual(targets({ tool_name: 'Bash', tool_input: {}, cwd: '/w' }), []);
  });

  void it('reads the files a Codex patch adds', () => {
    const patch = '*** Add File: a.py';
    assert.deepEqual(targets({ tool_name: 'apply_patch', tool_input: { command: patch }, cwd: '/w' }), ['/w/a.py']);
  });

  void it('reads a Serena file from the folder of the project Serena last activated by path', () => {
    const session = 'serena-path';
    targets({ session_id: session, tool_name: 'mcp__serena__activate_project', tool_input: { project: repo }, cwd: '/w' });
    const created = { session_id: session, tool_name: 'mcp__serena__create_text_file', tool_input: { relative_path: 'a.py' } };
    assert.deepEqual(targets({ ...created, cwd: '/w' }), [path.join(repo, 'a.py')]);
    fs.rmSync(statePath('skippy-typescript-only', session));
  });

  void it('reads a Serena file from the session folder when Serena was activated by name', () => {
    const session = 'serena-name';
    fs.rmSync(statePath('skippy-typescript-only', session), { force: true });
    targets({ session_id: session, tool_name: 'mcp__serena__activate_project', tool_input: { project: 'api' }, cwd: '/w' });
    const created = { session_id: session, tool_name: 'mcp__serena__create_text_file', tool_input: { relative_path: 'a.py' } };
    assert.deepEqual(targets({ ...created, cwd: '/w' }), ['/w/a.py']);
  });

  void it('reads a Serena file from the session folder when the record holds no project', () => {
    const session = 'serena-broken';
    const file = statePath('skippy-typescript-only', session);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"project": 1}');
    const created = { session_id: session, tool_name: 'mcp__serena__create_text_file', tool_input: { relative_path: 'a.py' } };
    assert.deepEqual(targets({ ...created, cwd: '/w' }), ['/w/a.py']);
    fs.rmSync(file);
  });

  void it('reads no file from a tool that writes none', () => {
    assert.deepEqual(targets({ tool_name: 'Read', tool_input: { file_path: 'a.py' }, cwd: '/w' }), []);
  });

  void it('reads no file from a call with no tool', () => {
    assert.deepEqual(targets({}), []);
  });
});

void describe('refused', () => {
  void it('refuses a new Python file in an acme repository, in a folder not made yet', () => {
    assert.equal(refused(path.join(repo, 'src', 'new.py')), true);
  });

  void it('refuses a new JavaScript module in an acme repository', () => {
    assert.equal(refused(path.join(repo, 'new.mjs')), true);
  });

  void it('refuses a new JSX file in an acme repository', () => {
    assert.equal(refused(path.join(repo, 'new.jsx')), true);
  });

  void it('allows a new TypeScript file', () => {
    assert.equal(refused(path.join(repo, 'new.ts')), false);
  });

  void it('allows a file that already exists', () => {
    assert.equal(refused(path.join(repo, 'old.py')), false);
  });

  void it('allows generated output under dist/', () => {
    assert.equal(refused(path.join(repo, 'dist', 'new.js')), false);
  });

  void it('allows generated output under node_modules/', () => {
    assert.equal(refused(path.join(repo, 'node_modules', 'x', 'new.cjs')), false);
  });

  void it('allows a path git ignores', () => {
    assert.equal(refused(path.join(repo, 'ignored', 'new.js')), false);
  });

  void it('allows a repository outside the acme organization, though its name says acme', () => {
    assert.equal(refused(path.join(elsewhere, 'repo', 'new.py')), false);
  });

  void it('allows a folder that is no repository', () => {
    assert.equal(refused(path.join(folder, 'new.py')), false);
  });
});

void describe('decide', () => {
  void it('denies a call that creates a refused file, naming it', () => {
    const file = path.join(repo, 'new.py');
    const result = decide({ tool_name: 'Write', tool_input: { file_path: file }, cwd: folder });
    assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(result.hookSpecificOutput.permissionDecisionReason, new RegExp(`creates ${file},`, 'u'));
  });

  void it('gives no decision for a file a cd took out of the repository', () => {
    assert.equal(decide({ tool_name: 'Bash', tool_input: { command: `cd ${base} && touch t.py` }, cwd: repo }), null);
  });

  void it('denies a file a cd took deeper into the repository', () => {
    const result = decide({ tool_name: 'Bash', tool_input: { command: 'cd sub && touch t.py' }, cwd: repo });
    assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(result.hookSpecificOutput.permissionDecisionReason, new RegExp(`creates ${path.join(repo, 'sub', 't.py')},`, 'u'));
  });

  void it('gives no decision for a call that creates no refused file', () => {
    assert.equal(decide({ tool_name: 'Write', tool_input: { file_path: path.join(repo, 'new.ts') }, cwd: folder }), null);
  });

  void it('finds the workspace from the process folder when the input names no folder', () => {
    const before = process.cwd();
    process.chdir(folder);
    const result = decide({ tool_name: 'Write', tool_input: { file_path: path.join(repo, 'new.py') } });
    process.chdir(before);
    assert.equal(result?.hookSpecificOutput.permissionDecision, 'deny');
  });

  void it('gives no decision outside an acme workspace', () => {
    assert.equal(decide({ tool_name: 'Write', tool_input: { file_path: path.join(repo, 'new.py') }, cwd: base }), null);
  });

  void it('removes the session record when the session ends', () => {
    const session = 'ending';
    targets({ session_id: session, tool_name: 'mcp__serena__activate_project', tool_input: { project: repo }, cwd: folder });
    assert.equal(decide({ hook_event_name: 'SessionEnd', session_id: session }), null);
    assert.equal(fs.existsSync(statePath('skippy-typescript-only', session)), false);
  });

  void it('removes nothing when a session with no id ends', () => {
    assert.equal(decide({ hook_event_name: 'SessionEnd' }), null);
  });
});

void describe('the hook as a command', () => {
  const run = (input: string): string => spawnSync('node', [HOOK], { input, encoding: 'utf8' }).stdout;

  void it('prints the deny for a refused call', () => {
    const input = JSON.stringify({ tool_name: 'Write', tool_input: { file_path: path.join(repo, 'new.py') }, cwd: folder });
    assert.match(run(input), /"permissionDecision":"deny"/u);
  });

  void it('prints nothing for input that is not JSON', () => {
    assert.equal(run('{'), '');
  });

  void it('prints nothing for JSON that is not an object', () => {
    assert.equal(run('1'), '');
  });
});
