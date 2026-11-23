import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { contextTokens, decide, GIVE_BACK, handle, HANDOFF_FILE, HOLD_MESSAGE, HOOK, MAX_HOLDS, STATE_DIR_NAME } from '../hooks/context-handoff.ts';
import { decide as run } from '../hooks/run.ts';
import { isObject, type HookInput } from '../hooks/lib.ts';

const ENTRY = fileURLToPath(new URL('../hooks/context-handoff.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-context-handoff-')));
const workspace = path.join(base, 'work');
const tmp = path.join(base, 'tmp');
const scratch = path.join(base, 'scratch');
const outside = path.join(base, 'elsewhere');
for (const folder of [workspace, tmp, scratch, outside]) fs.mkdirSync(folder, { recursive: true });
fs.writeFileSync(path.join(workspace, '.agent-workspace'), '');
const handoff = path.join(scratch, HANDOFF_FILE);
const transcript = path.join(base, 'session.jsonl');
const subagents = path.join(base, 'session', 'subagents');
const TMPDIR = process.env['TMPDIR'];
process.env['TMPDIR'] = tmp;
after(() => {
  process.env['TMPDIR'] = TMPDIR;
  fs.rmSync(base, { recursive: true, force: true });
});

const usageLine = (tokens: number): string => `${JSON.stringify({ message: { usage: { input_tokens: tokens } } })}\n`;
const stateDir = path.join(tmp, STATE_DIR_NAME);

beforeEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
  fs.rmSync(handoff, { force: true });
  fs.rmSync(subagents, { recursive: true, force: true });
  fs.writeFileSync(transcript, usageLine(500000));
});

const input = (event: string, extra: Partial<HookInput> = {}): HookInput => ({ hook_event_name: event, session_id: 's1', cwd: workspace,
  transcript_path: transcript, scratchpad_dir: scratch, ...extra });
const compact = (extra: Partial<HookInput> = {}): number => handle(input('PreCompact', { trigger: 'auto', ...extra })).code ?? 0;
const tool = (extra: Partial<HookInput> = {}): string | undefined =>
  decide(input('PreToolUse', { tool_name: 'Bash', ...extra }))?.hookSpecificOutput.permissionDecisionReason;
const stdout = (event: string, extra: Partial<HookInput> = {}): string => handle(input(event, extra)).stdout ?? '';

void describe('holding an auto-compaction', () => {
  void it('waits for the handoff, and goes ahead once it is written, taking the file off disk', () => {
    assert.deepEqual(handle(input('PreCompact', { trigger: 'auto' })), { stderr: HOLD_MESSAGE, code: 2 });
    fs.writeFileSync(handoff, 'TASK HANDOFF: x');
    assert.equal(compact(), 0);
    assert.equal(fs.existsSync(handoff), false);
  });

  void it('leaves a manual compaction, a subagent, Codex and a session outside a workspace alone', () => {
    assert.equal(compact({ trigger: 'manual' }), 0);
    assert.equal(compact({ agent_id: 'a1' }), 0);
    assert.equal(compact({ turn_id: 't1' }), 0);
    assert.equal(compact({ cwd: outside }), 0);
  });

  void it(`goes ahead after the last of ${String(MAX_HOLDS)} holds`, () => {
    for (let i = 0; i < MAX_HOLDS; i += 1) assert.equal(compact(), 2, String(i));
    assert.equal(compact(), 0);
  });

  void it('starts the holds again after a compaction from an earlier cycle', () => {
    for (let i = 0; i < MAX_HOLDS; i += 1) compact();
    fs.appendFileSync(transcript, `${JSON.stringify({ subtype: 'compact_boundary' })}\n`);
    assert.equal(compact(), 2);
  });

  void it('keeps the hold when a line only names a compaction', () => {
    compact();
    fs.appendFileSync(transcript, `${JSON.stringify({ subtype: 'other', note: 'compact_boundary' })}\n"compact_boundary"\n`);
    assert.equal(compact(), 2);
  });

  void it('removes a handoff left from before the hold began', () => {
    fs.writeFileSync(handoff, 'old');
    assert.equal(compact(), 2);
    assert.equal(fs.existsSync(handoff), false);
  });

  void it('writes the handoff beside the state file when the session has no scratchpad', () => {
    compact({ scratchpad_dir: '' });
    assert.ok(String(tool()).includes(`to this file: ${path.join(stateDir, 's1.md')}.`));
  });

  void it('leaves a live subagent with the larger context to compact, and holds for an idle or smaller one', () => {
    fs.mkdirSync(path.join(subagents, 'nested'), { recursive: true });
    const sub = path.join(subagents, 'nested', 'agent-1.jsonl');
    fs.writeFileSync(sub, usageLine(100));
    assert.equal(compact(), 2);
    fs.writeFileSync(sub, usageLine(900000));
    fs.utimesSync(sub, new Date(0), new Date(0));
    assert.equal(compact(), 2);
    fs.writeFileSync(sub, usageLine(900000));
    assert.equal(compact(), 0);
  });

  void it('gives no decision when the session names no transcript', () => {
    assert.throws(() => compact({ transcript_path: '' }));
  });
});

void describe('reading the context size', () => {
  void it('takes the latest request with usage, past error entries and lines that are not JSON', () => {
    fs.writeFileSync(transcript, usageLine(10) + usageLine(0) + '{"usage" not json\n' + JSON.stringify({ message: { usage: null } }) +
      '\n"usage"\n' + JSON.stringify({ message: 'usage' }) + '\n');
    assert.equal(contextTokens(transcript), 10);
  });

  void it('adds the input, cache and output tokens', () => {
    fs.writeFileSync(transcript, `${JSON.stringify({ message: { usage: { input_tokens: 1, cache_read_input_tokens: 2,
      cache_creation_input_tokens: 4, output_tokens: 8, other: 16, service_tier: 'x' } } })}\n`);
    assert.equal(contextTokens(transcript), 15);
  });

  void it('reads further back than the first span, and answers 0 when no line has usage', () => {
    fs.writeFileSync(transcript, usageLine(7) + `${'x'.repeat(2 << 20)}\n`);
    assert.equal(contextTokens(transcript), 7);
    fs.writeFileSync(transcript, '{"a": 1}\n');
    assert.equal(contextTokens(transcript), 0);
  });
});

void describe('asking for the handoff', () => {
  void it('denies one tool call with the skill and the file, once', () => {
    compact();
    assert.equal(tool(), `${HOOK} denied this Bash call. Context has reached the compaction threshold, and compaction is on hold ` +
      `until you write a task handoff. Do it now: invoke the skippy:compaction-handoff skill and write the handoff for the current ` +
      `task to this file: ${handoff}. Do not print it in the chat. Say in one line that it is written, then carry on with ` +
      'whatever is left of the task without stopping to ask. Compaction runs on its own as soon as the file exists. The handoff ' +
      'is given back to you after it and the file is removed. This tool call was not run. Make it again after the handoff.');
    assert.equal(tool(), undefined);
  });

  void it('asks at the end of a turn as context', () => {
    compact();
    assert.match(stdout('Stop'), /^\{"hookSpecificOutput":\{"hookEventName":"Stop","additionalContext":"Context has reached the compaction threshold/u);
    assert.equal(stdout('Stop'), '');
  });

  void it('asks nothing with no compaction waiting, of a subagent, or in Codex', () => {
    assert.equal(tool(), undefined);
    assert.equal(stdout('Stop'), '');
    compact();
    assert.equal(tool({ agent_id: 'a1' }), undefined);
    assert.equal(tool({ turn_id: 't1' }), undefined);
  });

  void it('asks through run.ts on any tool', () => {
    compact();
    assert.match(String(run(input('PreToolUse', { tool_name: 'mcp__any__tool' }))?.hookSpecificOutput.permissionDecisionReason),
      /^skippy\/hooks\/context-handoff\.ts denied this mcp__any__tool call/u);
  });
});

void describe('after the compaction', () => {
  void it('gives the handoff back once, without the repositories\' rules', () => {
    compact();
    fs.writeFileSync(handoff, '  TASK HANDOFF: x\n');
    compact();
    assert.equal(stdout('SessionStart', { source: 'compact' }), JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart',
      additionalContext: `${GIVE_BACK}TASK HANDOFF: x` } }));
    assert.equal(stdout('SessionStart', { source: 'compact' }), '');
  });

  void it('keeps the hold and its ask when the compaction was not released', () => {
    compact();
    assert.equal(stdout('SessionStart', { source: 'compact' }), '');
    assert.notEqual(tool(), undefined);
  });

  void it('gives nothing back when the last hold released it with no handoff, and on a start that is not a compaction', () => {
    for (let i = 0; i <= MAX_HOLDS; i += 1) compact();
    assert.equal(stdout('SessionStart', { source: 'resume' }), '');
    assert.equal(stdout('SessionStart', { source: 'compact' }), '');
    assert.equal(fs.readdirSync(stateDir).length, 0);
  });
});

void describe('the end of a session', () => {
  void it('removes the handoff and the state file, and does nothing without them', () => {
    compact();
    fs.writeFileSync(handoff, 'draft');
    handle(input('SessionEnd'));
    assert.equal(fs.existsSync(handoff), false);
    assert.deepEqual(fs.readdirSync(stateDir), []);
    assert.deepEqual(handle(input('SessionEnd')), {});
    assert.deepEqual(handle(input('Notification')), {});
  });
});

void describe('the hook command', () => {
  const runHook = (payload: string): ReturnType<typeof spawnSync> =>
    spawnSync('node', [ENTRY], { input: payload, encoding: 'utf8', env: { ...process.env, TMPDIR: tmp } });

  void it('exits 2 with the hold message on stderr while it holds', () => {
    const done = runHook(JSON.stringify(input('PreCompact', { trigger: 'auto' })));
    assert.deepEqual([done.status, done.stderr, done.stdout], [2, `${HOLD_MESSAGE}\n`, '']);
  });

  void it('prints the give-back and exits 0', () => {
    compact();
    fs.writeFileSync(handoff, 'TASK HANDOFF: x');
    compact();
    const done = runHook(JSON.stringify(input('SessionStart', { source: 'compact' })));
    assert.equal(done.status, 0);
    assert.match(String(done.stdout), /TASK HANDOFF: x/u);
  });

  void it("is found from a folder under the workspace with no plugin root, the way Codex runs it, and Claude Code's root wins", () => {
    // The first SessionEnd command in .codex/hooks.json: hooks.SessionEnd[0].hooks[0].command.
    const field = (value: unknown, key: string | number): unknown =>
      (Array.isArray(value) ? value[Number(key)] : isObject(value) ? value[String(key)] : undefined);
    const hooks: unknown = JSON.parse(fs.readFileSync(new URL('../../.codex/hooks.json', import.meta.url), 'utf8'));
    const command = String(['hooks', 'SessionEnd', 0, 'hooks', 0, 'command'].reduce(field, hooks));
    assert.match(command, /context-handoff\.ts/u);
    const shell = (env: NodeJS.ProcessEnv) => spawnSync('sh', ['-c', command],
      { input: JSON.stringify({ hook_event_name: 'SessionEnd', session_id: 'hook-commands-test', cwd: ENTRY }), encoding: 'utf8',
        cwd: path.dirname(ENTRY), env });
    const { CLAUDE_PLUGIN_ROOT: _root, ...withoutRoot } = process.env;
    assert.equal(shell(withoutRoot).status, 0);
    const missing = path.join(base, 'no-plugin');
    assert.ok(shell({ ...process.env, CLAUDE_PLUGIN_ROOT: missing }).stderr.includes(missing));
  });

  void it('gives no decision on input it cannot read', () => {
    for (const payload of ['not json', '[1]']) {
      const done = runHook(payload);
      assert.deepEqual([done.status, done.stdout, done.stderr], [0, '', ''], payload);
    }
  });
});
