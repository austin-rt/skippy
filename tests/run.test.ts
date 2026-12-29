import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import './scope.ts';
import { dispatch, matcherOf, wanted, type Entry } from '../hooks/dispatch.ts';
import { configure, OPT_IN, output, settings, type HookInput, type PreToolUseOutput } from '../hooks/lib.ts';
import { active, HOOKS } from '../hooks/run.ts';

const RUN = fileURLToPath(new URL('../hooks/run.ts', import.meta.url));
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skippy-run-')));
const given = { ...settings };
afterEach(() => {
  configure(given);
});
after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

const bash = (command: string): HookInput => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd: base });
const fixed = (result: PreToolUseOutput | null) => (): PreToolUseOutput | null => result;
const reasonOf = (result: PreToolUseOutput | null): string | undefined => result?.hookSpecificOutput.permissionDecisionReason;
const broken = (): PreToolUseOutput | null => {
  throw new Error('broken');
};

void describe('which hooks run', () => {
  void it('matches a matcher against the whole tool name', () => {
    assert.equal(wanted('Bash|Edit', 'Bash'), true);
    assert.equal(wanted('Bash|Edit', 'BashOutput'), false);
    assert.equal(wanted('Bash|Edit', 'mcp__other__Bash'), false);
    assert.equal(wanted('mcp__github__.*', 'mcp__github__create_pull_request'), true);
  });

  void it('registers each matcher of a table once', () => {
    assert.equal(matcherOf([['a', 'Bash', fixed(null)], ['b', 'Bash', fixed(null)], ['c', 'Edit', fixed(null)]]), 'Bash|Edit');
  });

  void it('runs the hooks that are not opt-in by default', () => {
    configure({ on: [] });
    assert.deepEqual(active().map(([name]) => name), ['repo-rules', 'no-secrets', 'destructive-git-guard', 'parallel-prod-calls']);
  });

  void it('runs an opt-in hook the settings turn on, and not one they turn off', () => {
    configure({ on: ['no-coauthor'], off: ['no-secrets'] });
    assert.deepEqual(active().map(([name]) => name), ['repo-rules', 'destructive-git-guard', 'parallel-prod-calls', 'no-coauthor']);
  });

  void it('names only hooks of the table as opt-in', () => {
    assert.deepEqual([...OPT_IN].filter((name) => !HOOKS.some(([hook]) => hook === name)), []);
  });

  void it('runs each hook on exactly the tools it reads', () => {
    const EVERY = ['context-handoff', 'repo-rules'];
    const OUT = ['no-secrets', 'writing-style'];
    const cases: [tool: string, hooks: string[]][] = [
      ['Bash', ['typescript-only', ...OUT, 'vault-by-id', 'pr-gate', 'destructive-git-guard', 'parallel-prod-calls', 'rerun-gate', 'no-coauthor', 'conventional-commits']],
      ['Write', ['typescript-only', 'vault-by-id']],
      ['mcp__serena__activate_project', ['typescript-only']],
      ['mcp__github__add_issue_comment', [...OUT, 'no-coauthor']],
      ['mcp__github__create_pull_request', [...OUT, 'pr-gate', 'no-coauthor']],
      ['mcp__bitwarden-3__get', ['vault-by-id']],
      ['mcp__bitwarden__get_item', []],
      ['Workflow', ['subagent-model-required']],
      ['Read', []],
    ];
    for (const [tool, hooks] of cases) assert.deepEqual(HOOKS.filter(([, matcher]) => wanted(matcher, tool)).map(([name]) => name), [...EVERY, ...hooks], tool);
  });
});

void describe('one answer for every hook', () => {
  const deny: Entry = ['d', 'Bash', fixed(output('deny', 'denied'))];
  const ask: Entry = ['a', 'Bash', fixed(output('ask', 'asked'))];
  const allow: Entry = ['al', 'Bash', fixed(output('allow', 'fine'))];

  void it('gives a deny over an ask and an allow, whatever their order', () => {
    assert.equal(reasonOf(dispatch(bash('x'), [ask, deny])), 'denied');
    assert.equal(reasonOf(dispatch(bash('x'), [deny, ask, allow])), 'denied');
  });

  void it('gives an ask over an allow', () => {
    assert.equal(reasonOf(dispatch(bash('x'), [allow, ask])), 'asked');
  });

  void it('keeps the first reason when two hooks give the same decision', () => {
    assert.equal(reasonOf(dispatch(bash('x'), [deny, ['e', 'Bash', fixed(output('deny', 'second'))]])), 'denied');
  });

  void it('joins the context of every hook that gives one', () => {
    const context = (text: string): PreToolUseOutput => ({ hookSpecificOutput: { ...output('deny', text).hookSpecificOutput, additionalContext: text } });
    assert.equal(dispatch(bash('x'), [['a', 'Bash', fixed(context('one'))], ['b', 'Bash', fixed(context('two'))]])?.hookSpecificOutput.additionalContext, 'one\n\ntwo');
  });

  void it('reads an input that names no tool as the empty tool name', () => {
    assert.equal(reasonOf(dispatch({ cwd: base }, [['empty', '', fixed(output('deny', 'no'))]])), 'no');
  });

  void it('gives no answer when no hook that takes the tool decides', () => {
    assert.equal(dispatch({ tool_name: 'Read' }, [deny]), null);
    assert.equal(dispatch(bash('x'), [['quiet', 'Bash', fixed(null)]]), null);
  });

  void it('still runs the other hooks when one throws', () => {
    assert.equal(reasonOf(dispatch(bash('x'), [['broken', 'Bash', broken], deny])), 'denied');
  });
});

void describe('strict', () => {
  void it('refuses the call when a hook throws', () => {
    configure({ strict: () => 'Ask first.' });
    assert.equal(reasonOf(dispatch(bash('x'), [['broken', 'Bash', broken]])),
      'The broken hook could not check this call, and here a call it could not check does not run. Ask first.');
  });

  void it('ends every refusal with its sentence once, and leaves asks as they were', () => {
    configure({ strict: () => 'Ask first.' });
    const reason = (kind: 'deny' | 'ask', text: string): string | undefined => reasonOf(dispatch(bash('x'), [['h', 'Bash', fixed(output(kind, text))]]));
    assert.deepEqual([reason('deny', 'denied.'), reason('deny', 'denied. Ask first.'), reason('ask', 'asked.')],
      ['denied. Ask first.', 'denied. Ask first.', 'asked.']);
  });
});

void describe('the hooks in one process', () => {
  void it('denies a call one hook refuses and lets a plain one through, with no settings file', () => {
    const run = (command: string): string => spawnSync('node', [RUN], { input: JSON.stringify(bash(command)), encoding: 'utf8',
      env: { ...process.env, SKIPPY_CONFIG: path.join(base, 'none.json') } }).stdout;
    assert.match(run('git push -f'), /"permissionDecision":"deny".*destructive-git-guard/u);
    assert.equal(run('git status'), '');
  });
});

void describe('a hook on its own events', () => {
  const event = (hook: string, input: object, on: string[]): number | null => {
    const config = path.join(base, 'config.json');
    fs.writeFileSync(config, JSON.stringify({ on, records: path.join(base, 'records') }));
    return spawnSync('node', [fileURLToPath(new URL(`../hooks/${hook}.ts`, import.meta.url))],
      { input: JSON.stringify({ cwd: base, session_id: 'events', ...input }), env: { ...process.env, SKIPPY_CONFIG: config, TMPDIR: base } }).status;
  };

  void it('holds a compaction only once context-handoff is on', () => {
    const transcript = path.join(base, 'session.jsonl');
    fs.writeFileSync(transcript, `${JSON.stringify({ message: { usage: { input_tokens: 500000 } } })}\n`);
    const compaction = { hook_event_name: 'PreCompact', trigger: 'auto', scratchpad_dir: base, transcript_path: transcript };
    assert.deepEqual([event('context-handoff', compaction, []), event('context-handoff', compaction, ['context-handoff'])], [0, 2]);
  });

  void it('records a tester\'s pass only once pr-gate is on', () => {
    const git = (...args: string[]): string => execFileSync('git', ['-C', base, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'start');
    const head = git('rev-parse', 'HEAD');
    const pass = { hook_event_name: 'SubagentStop', agent_type: 'skippy:qa-tester', last_assistant_message: `tested: ${base} ${head}\nverdict: PASS` };
    const recorded = (on: string[]): boolean => {
      event('pr-gate', pass, on);
      return fs.existsSync(path.join(base, 'records'));
    };
    assert.deepEqual([recorded([]), recorded(['pr-gate'])], [false, true]);
  });
});
