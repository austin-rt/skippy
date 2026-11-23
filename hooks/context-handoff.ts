// Task handoff around auto-compaction.
// PreCompact (auto): holds compaction until the agent has written a task handoff to a file in the session's temp
// folder, for at most MAX_HOLDS requests. A subagent's compaction is left alone.
// PreToolUse, Stop: tells the agent once to write that file with the compaction-handoff skill and keep the handoff
// out of the chat. Mid-turn that is a denied tool call, because the agent ignores context attached to a tool result as a
// possible injection. run.ts runs the PreToolUse part, and this file runs on the other events.
// SessionStart (compact): puts the handoff back in context after a compaction this hook released.
// SessionEnd: removes the handoff file and the state file, which lives in the temp folder.
// CLAUDE_AUTOCOMPACT_PCT_OVERRIDE in Claude Code's settings sets the threshold auto-compaction fires at. Any exception exits 0
// with no decision.
import fs from 'node:fs';
import path from 'node:path';
import { hasState, isObject, named, output, readState, root, runEvent, statePath, text, writeState, type Answer, type HookInput, type PreToolUseOutput } from './workspace.ts';

export const STATE_DIR_NAME = 'skippy-context-handoff';
export const HANDOFF_FILE = 'task-handoff.md';
const COMPACTED = 'compact_boundary';
export const MAX_HOLDS = 8;
const LIVE_SECONDS = 120;
const TOKEN_KEYS = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'];
// The end of the transcript read first for the latest usage, growing eightfold until the whole file is read.
const FIRST_SPAN = 1 << 20;
export const HOLD_MESSAGE = 'Compaction is on hold until the agent writes its task handoff.';
export const HOOK = 'skippy/hooks/context-handoff.ts';
const NUDGE = (file: string): string => 'Context has reached the compaction threshold, and compaction is on hold until you ' +
  `write a task handoff. Do it now: invoke the ${named('compaction-handoff')} skill and write the handoff for the current task ` +
  `to this file: ${file}. Do not print it in the chat. Say in one line that it is written, then carry on with whatever is ` +
  'left of the task without stopping to ask. Compaction runs on its own as soon as the file exists. The handoff is given ' +
  'back to you after it and the file is removed.';
const DENIED = ' This tool call was not run. Make it again after the handoff.';
export const GIVE_BACK = "This is the task handoff you wrote just before this compaction. It is the record of where the " +
  'task stands, so go by it where the summary differs. Carry on from its REMAINING section and do not write another ' +
  "handoff. Rules from a repository's own AGENTS.md are not carried over: they come back the first time a tool call " +
  'touches that repository. If the text below is cut off and a file path is shown in its place, read that file in full ' +
  'first.\n\n';

interface State {
  holds: number;
  nudged: boolean;
  released: boolean;
  text: string;
  offset: number;
  handoff: string;
}

const isFile = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

function handoffPath(data: HookInput, file: string): string {
  const scratchpad = text(data.scratchpad_dir);
  return scratchpad === '' ? file.replace(/\.[^./]*$/u, '') + '.md' : path.join(scratchpad, HANDOFF_FILE);
}

const NO_STATE: State = { holds: 0, nudged: false, released: false, text: '', offset: 0, handoff: '' };
const loadState = (file: string): State | null => (hasState(file) ? readState(file, NO_STATE) : null);

const readHandoff = (file: string): string => (isFile(file) ? fs.readFileSync(file, 'utf8').trim() : '');

function discard(file: string): void {
  if (isFile(file)) fs.rmSync(file);
}

/** Whether the transcript recorded a compaction after the byte offset. */
function compactedSince(transcript: string, offset: number): boolean {
  const lines = fs.readFileSync(transcript).subarray(offset).toString('utf8').split('\n');
  return lines.some((line) => {
    if (!line.includes(COMPACTED)) return false;
    const entry: unknown = JSON.parse(line);
    return isObject(entry) && entry['subtype'] === COMPACTED;
  });
}

/** The tokens of one transcript line's usage, or 0 when it holds none or is not JSON. */
function lineTokens(line: string): number {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return 0;
  }
  const message = isObject(entry) ? entry['message'] : undefined;
  const usage = isObject(message) ? message['usage'] : undefined;
  return TOKEN_KEYS.reduce((sum, key) => {
    const value = isObject(usage) ? usage[key] : undefined;
    return sum + (typeof value === 'number' ? value : 0);
  }, 0);
}

/** Tokens in the latest request recorded in a transcript. Error entries carry zero usage. */
export function contextTokens(transcript: string): number {
  const size = fs.statSync(transcript).size;
  const fd = fs.openSync(transcript, 'r');
  try {
    for (let span = FIRST_SPAN; ; span *= 8) {
      const start = Math.max(0, size - span);
      const bytes = Buffer.alloc(size - start);
      fs.readSync(fd, bytes, 0, bytes.length, start);
      const lines = bytes.toString('utf8').split(/\r?\n/u).reverse();
      const tokens = lines.filter((l) => l.includes('"usage"')).map(lineTokens).find((n) => n > 0);
      if (tokens !== undefined) return tokens;
      if (span >= size) return 0;
    }
  } finally {
    fs.closeSync(fd);
  }
}

// PreCompact input carries no agent_id, so the larger live context is taken as the one compacting.
function subagentIsCompacting(transcript: string): boolean {
  const mainTokens = contextTokens(transcript);
  const live = Date.now() - LIVE_SECONDS * 1000;
  const folder = path.join(transcript.replace(/\.[^./]*$/u, ''), 'subagents');
  return fs.globSync('**/agent-*.jsonl', { cwd: folder }).map((f) => path.join(folder, f))
    .some((sub) => fs.statSync(sub).mtimeMs >= live && contextTokens(sub) > mainTokens);
}

function hold(data: HookInput, file: string): Answer {
  if (data.trigger !== 'auto') return {};
  const transcript = text(data.transcript_path);
  if (subagentIsCompacting(transcript)) return {};
  let state = loadState(file);
  // The give-back for that compaction never ran, so this state is from an old cycle.
  if (state !== null && compactedSince(transcript, state.offset)) state = null;
  if (state === null) {
    state = { holds: 0, nudged: false, released: false, text: '', offset: fs.statSync(transcript).size, handoff: handoffPath(data, file) };
    discard(state.handoff);
  }
  const written = readHandoff(state.handoff);
  if (written !== '') {
    // Off disk before compaction, or Claude Code re-attaches the file and the handoff lands twice.
    state.text = written;
    discard(state.handoff);
  }
  state.released = state.text !== '' || state.holds >= MAX_HOLDS;
  if (!state.released) state.holds += 1;
  writeState(file, state);
  return state.released ? {} : { stderr: HOLD_MESSAGE, code: 2 };
}

/** The ask for the handoff, once per hold: the request, or null when none is due. */
function request(file: string): string | null {
  const state = loadState(file);
  if (state === null || state.nudged) return null;
  state.nudged = true;
  writeState(file, state);
  return NUDGE(state.handoff);
}

function giveBack(data: HookInput, file: string): Answer {
  if (data.source !== 'compact') return {};
  const state = loadState(file);
  if (!state?.released) return {};
  fs.rmSync(file);
  if (state.text === '') return {};
  return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: GIVE_BACK + state.text } }) };
}

function end(file: string): Answer {
  const state = loadState(file);
  if (state !== null) {
    discard(state.handoff);
    fs.rmSync(file);
  }
  return {};
}

/** The state file for this session, or null when the hook does nothing for this input. Codex keeps its transcript in a
 * format this hook does not read, and compacts at its own threshold. */
function stateFile(data: HookInput): string | null {
  if (text(data.agent_id) !== '' || 'turn_id' in data || root(data.cwd ?? process.cwd()) === null) return null;
  return statePath(STATE_DIR_NAME, text(data.session_id));
}

/** The PreToolUse part, which run.ts runs. */
export function decide(data: HookInput): PreToolUseOutput | null {
  const file = stateFile(data);
  const ask = file === null ? null : request(file);
  return ask === null ? null : output('deny', `${HOOK} denied this ${text(data.tool_name)} call. ${ask}${DENIED}`);
}

/** The Stop, PreCompact, SessionStart and SessionEnd parts. */
export function handle(data: HookInput): Answer {
  const file = stateFile(data);
  if (file === null) return {};
  switch (data.hook_event_name) {
    case 'PreCompact':
      return hold(data, file);
    case 'Stop': {
      const ask = request(file);
      return ask === null ? {} : { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'Stop', additionalContext: ask } }) };
    }
    case 'SessionStart':
      return giveBack(data, file);
    case 'SessionEnd':
      return end(file);
    default:
      return {};
  }
}

if (import.meta.main) runEvent(handle);
