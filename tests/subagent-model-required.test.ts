import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import './scope.ts';
import { settings } from '../hooks/lib.ts';
import { agentCalls, decide, definitionHasModel, HOOK, namesModel, skipString } from '../hooks/subagent-model-required.ts';

const RUN = fileURLToPath(new URL('../hooks/run.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-subagent-model-')));
const workspace = path.join(base, 'work');
const repo = path.join(workspace, 'api');
const outside = path.join(base, 'elsewhere');
// A home of the tests' own, so a person's ~/.claude/agents does not decide a test.
const home = path.join(base, 'home');
for (const folder of [repo, outside, path.join(home, '.claude', 'agents'), path.join(repo, '.claude', 'agents')]) fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(workspace, '.agent-workspace'), '');
const HOME = process.env['HOME'];
process.env['HOME'] = home;
after(() => {
  process.env['HOME'] = HOME;
  fs.rmSync(base, { recursive: true, force: true });
});

const decision = (tool: string, input: Record<string, unknown>, cwd = repo): string | undefined =>
  decide({ tool_name: tool, tool_input: input, cwd })?.hookSpecificOutput.permissionDecision;
const reason = (tool: string, input: Record<string, unknown>): string =>
  String(decide({ tool_name: tool, tool_input: input, cwd: repo })?.hookSpecificOutput.permissionDecisionReason);
const workflow = (script: string): string | undefined => decision('Workflow', { script });
const agent = (extra: Record<string, unknown>): string | undefined => decision('Agent', { description: 'look', prompt: 'p', ...extra });
const definition = (folder: string, name: string, text: string): void => {
  fs.writeFileSync(path.join(folder, `${name}.md`), text);
};

void describe('an Agent call', () => {
  void it('runs with a model or as a fork, and is refused without one', () => {
    assert.equal(agent({ model: 'haiku' }), undefined);
    assert.equal(agent({ subagent_type: 'fork' }), undefined);
    assert.equal(agent({}), 'deny');
    assert.equal(agent({ model: '' }), 'deny');
  });

  void it('names the call and its type in the refusal', () => {
    assert.ok(reason('Agent', { description: 'look', prompt: 'p' }).startsWith(`${HOOK} denied the Agent call \`look\` (subagent_type none): ` +
      'it passes no `model`. Pick the least capable model'));
    assert.match(reason('Agent', { prompt: 'p', subagent_type: 'Explore' }), /the Agent call `` \(subagent_type Explore\)/u);
  });

  void it("runs an agent of the plugin whose plugin definition sets a model, and reads only the plugin's", () => {
    assert.equal(agent({ subagent_type: 'skippy:locate' }), undefined);
    definition(path.join(repo, '.claude', 'agents'), 'no-such-agent', '---\nname: no-such-agent\nmodel: sonnet\n---\nbody\n');
    assert.equal(agent({ subagent_type: 'skippy:no-such-agent' }), 'deny');
    assert.ok(fs.existsSync(path.join(settings.agents, 'locate.md')));
  });

  void it("runs another agent whose definition in the repository or the home folder sets a model", () => {
    definition(path.join(repo, '.claude', 'agents'), 'repo-agent', '---\nname: repo-agent\nmodel: haiku\n---\n');
    definition(path.join(home, '.claude', 'agents'), 'home-agent', '---\nname: home-agent\nmodel:\n  sonnet\n---\n');
    assert.equal(agent({ subagent_type: 'repo-agent' }), undefined);
    assert.equal(agent({ subagent_type: 'home-agent' }), undefined);
    definition(path.join(repo, '.claude', 'agents'), 'crlf-agent', '---\r\nname: crlf-agent\r\nmodel: haiku\r\n---\r\n');
    assert.equal(agent({ subagent_type: 'crlf-agent' }), undefined);
  });

  void it('is refused when the definition sets no model, has no frontmatter, or is missing', () => {
    definition(path.join(repo, '.claude', 'agents'), 'no-model', '---\nname: no-model\n---\nmodel: haiku\n');
    definition(path.join(repo, '.claude', 'agents'), 'no-frontmatter', 'model: haiku\n');
    definition(path.join(repo, '.claude', 'agents'), 'empty-model', '---\nmodel: \n---\n');
    for (const type of ['no-model', 'no-frontmatter', 'empty-model', 'missing']) assert.equal(definitionHasModel(type, repo), false, type);
    assert.equal(agent({ subagent_type: 'no-model' }), 'deny');
  });
});

void describe('a Workflow script', () => {
  void it('runs when every agent() call names a model, a variable included', () => {
    assert.equal(workflow("await agent('look', {model: 'haiku'})"), undefined);
    assert.equal(workflow("const M = 'haiku'\nawait agent('look', {model: M})"), undefined);
  });

  void it('is refused when a call names no model, an empty one, undefined or null', () => {
    for (const script of ["await agent('look', {label: 'x'})", "await agent('look', {model: ''})", "await agent('look', {submodel: 'haiku'})",
      'await agent("look", {model: " "})', "await agent('look', {model: undefined})", "await agent('look', {model: null})",
      "await agent('use model: opus', {label: 'x'})", 'await agent (`a`, {$model: `x`})']) {
      assert.equal(workflow(script), 'deny', script);
    }
  });

  void it('names each refused call, its space folded, in the refusal', () => {
    assert.ok(reason('Workflow', { script: "await agent('a', {model: 'haiku'})\nawait agent('find x',\n  {label: 'y'})" })
      .startsWith(`${HOOK} denied this Workflow: 1 agent() call(s) pass no \`model\` inline in their options object: \`'find x', {label: 'y'}\`. ` +
        'Add a model to every agent() call.'));
    assert.match(reason('Workflow', { script: `agent('${'x'.repeat(100)}')\nagent()` }), new RegExp(`\`'${'x'.repeat(79)} \\| \``, 'u'));
  });

  void it('reads the script a scriptPath names, from the home folder too', () => {
    fs.writeFileSync(path.join(home, 'flow.js'), "await agent('look', {label: 'x'})");
    assert.equal(decision('Workflow', { scriptPath: '~/flow.js' }), 'deny');
    assert.equal(decision('Workflow', { scriptPath: path.join(home, 'flow.js') }), 'deny');
    assert.equal(decision('Workflow', { name: 'saved' }), undefined);
    assert.throws(() => decision('Workflow', { scriptPath: path.join(home, 'missing.js') }));
  });
});

void describe('reading agent() calls', () => {
  void it('skips comments, strings and names that only end in agent', () => {
    assert.deepEqual(agentCalls("// agent('a')\n/* agent('b') */ 'agent(c)' x.agent('d') myagent('e') _agent('f') agent('g')"), ["'g'"]);
    assert.deepEqual(agentCalls("agent('a') /* agent('b')"), ["'a'"]);
    assert.deepEqual(agentCalls("agent('a') // agent('b')"), ["'a'"]);
  });

  void it('reads a call to its closing parenthesis, past brackets and strings that hold one', () => {
    assert.deepEqual(agentCalls("agent('a)', {x: [f(1)]}, `b${')'}`) + 1"), ["'a)', {x: [f(1)]}, `b${')'}`"]);
    assert.deepEqual(agentCalls("agent('a', {model: 'x'"), ["'a', {model: 'x"]);
  });

  void it('skips an escaped quote inside a string, and runs to the end of one that never closes', () => {
    assert.equal(skipString(String.raw`'a\'b' c`, 0), 6);
    assert.equal(skipString("'abc", 0), 4);
  });

  void it('takes model only as a key of its own', () => {
    assert.equal(namesModel("{model: 'x'}"), true);
    assert.equal(namesModel("{_model: 'x'}"), false);
    assert.equal(namesModel("{model: ''}"), false);
    assert.equal(namesModel('{model:'), true);
  });
});

void describe('where the gate runs', () => {
  void it('gives no decision outside a workspace, or for another tool', () => {
    assert.equal(agent({}), 'deny');
    assert.equal(decision('Agent', { description: 'look' }, outside), undefined);
    assert.equal(decision('Agent', { description: 'look' }, workspace), 'deny');
    assert.equal(decision('Bash', { command: 'agent(x)' }), undefined);
    assert.equal(decide({ tool_name: 'Read' }), null);
    assert.equal(decide({ cwd: repo }), null);
    assert.equal(decide({ tool_name: 'Agent', cwd: repo })?.hookSpecificOutput.permissionDecision, 'deny');
  });

  void it('denies through run.ts', () => {
    const out = spawnSync('node', [RUN], { input: JSON.stringify({ tool_name: 'Agent', tool_input: { description: 'look' }, cwd: repo }),
      encoding: 'utf8', cwd: repo, env: { ...process.env, HOME: home } }).stdout;
    assert.match(out, /subagent-model-required\.ts denied the Agent call/u);
  });
});
