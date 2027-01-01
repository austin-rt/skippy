// What the hooks beside it share: which calls they answer for, the settings that say so, their state files, and how a hook
// reads its input and answers. Not a hook itself.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fullPath, inFolders } from './shell-words.ts';

/** The most a hook reads from a command it runs. Node's 1 MiB default would cut off a large change's output unseen. */
export const MAX_OUTPUT = 512 * 1024 * 1024;

/** Where the hooks answer and what they name. A setup that ships them inside its own plugin sets these in code with
 * configure(). Anyone else sets them in a file (loadSettings). */
export interface Settings {
  /** The file that marks a workspace: the hooks answer only for a call in a folder that holds it. Null answers everywhere. */
  within: string | null;
  /** The file that marks a workspace whose own install of these hooks answers, so this one stays out of it. */
  except: string | null;
  /** Whether a hook still answers outside the workspace. everywhere is true for a hook that guards every folder. */
  outside: (data: HookInput, everywhere: boolean) => boolean;
  /** The lone checkout outside a workspace that repo-rules treats as one. */
  checkout: (data: HookInput) => string | undefined;
  /** The origins the repository rules apply to (conventional-commits, typescript-only, vault-by-id). Null is every one. */
  repositories: RegExp | null;
  /** The plugin's name, which prefixes its skills and subagents. Empty when they are installed without one. */
  plugin: string;
  /** The folder of the plugin's subagents. */
  agents: string;
  /** The folder pr-gate keeps its passes in. */
  records: string;
  /** The branch pr-gate holds a pull request into. */
  base: string;
  /** The hosts, boxes and scripts parallel-prod-calls counts as prod, each a regular expression. */
  prod: string[];
  /** The tools that post to a chat, which the text checks read. */
  chatPosts: RegExp | null;
  /** The file that says which vault item serves which use. */
  credentials: string;
  /** The sentence that ends the refusal of a call no hook could check, where such a call must not run. Null lets it run. */
  strict: () => string | null;
  /** The hooks turned on beside the ones that run by default, and the ones turned off, by name (run.ts). */
  on: string[];
  off: string[];
}

const PLUGIN = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

export const DEFAULTS: Settings = {
  within: null,
  except: null,
  outside: () => false,
  checkout: () => undefined,
  repositories: null,
  plugin: 'skippy',
  agents: path.join(PLUGIN, 'agents'),
  records: path.join(os.homedir(), '.skippy', 'pr-gate'),
  base: 'develop',
  prod: [],
  chatPosts: null,
  credentials: 'the credentials file',
  strict: () => null,
  on: [],
  off: [],
};

export const settings: Settings = { ...DEFAULTS };

/** The hooks that hold work to one team's way of doing it. They run only once the settings turn them on. */
export const OPT_IN = new Set(['context-handoff', 'typescript-only', 'writing-style', 'vault-by-id', 'pr-gate', 'rerun-gate', 'no-coauthor',
  'conventional-commits', 'subagent-model-required']);

/** Whether the settings let a hook run. */
export const turnedOn = (name: string): boolean => (!OPT_IN.has(name) || settings.on.includes(name)) && !settings.off.includes(name);

// A setup that sets these in code ships them to its people, so a person's own settings file never changes them.
let setInCode = false;

export const configure = (values: Partial<Settings>): void => {
  setInCode = true;
  Object.assign(settings, values);
};

function readSettings(): void {
  if (!setInCode) loadSettings();
}

/** A skill's or subagent's name as a session calls it, with the plugin's prefix when there is one. */
export const named = (name: string): string => (settings.plugin === '' ? name : `${settings.plugin}:${name}`);

/** The nearest folder that holds the marker file, from the folder up, or null. */
export function root(folder: string, marker = settings.within): string | null {
  if (marker === null) return null;
  let p = path.resolve(folder);
  while (!fs.statSync(path.join(p, marker), { throwIfNoEntry: false })?.isFile()) {
    if (p === path.dirname(p)) return null;
    p = path.dirname(p);
  }
  return p;
}

/**
 * The workspace a call works in, or null: that of the session's folder, of a folder a Bash command changes into, or of
 * the folder the session started in, which Claude Code gives hooks as CLAUDE_PROJECT_DIR. A `cd` moves the session's
 * folder for every later call, so a session started in the workspace stays in it.
 */
export function callRoot(data: HookInput, start = process.env['CLAUDE_PROJECT_DIR'] ?? '', marker = settings.within): string | null {
  for (const folder of callFolders(data, start)) {
    const found = root(folder, marker);
    if (found !== null) return found;
  }
  return null;
}

/** Whether the settings' repository rules apply to the checkout a folder is in. */
export function listed(folder: string): boolean {
  const run = spawnSync('git', ['-C', folder, 'remote', 'get-url', 'origin'], { encoding: 'utf8' });
  return settings.repositories === null || settings.repositories.test(run.status === 0 ? run.stdout : '');
}

/** The folders a call works in: the session's folder, the folders a Bash command changes into, and the start folder. */
export function callFolders(data: HookInput, start: string): string[] {
  const cwd = data.cwd ?? process.cwd();
  const command = data.tool_name === 'Bash' ? text(data.tool_input?.['command']) : '';
  return [cwd, ...inFolders(command, cwd).map(([, folder]) => folder), start].filter((folder) => folder !== '');
}

/** Whether a hook answers for a call. everywhere marks a hook that guards every folder. */
export function covered(data: HookInput, everywhere: boolean, start = process.env['CLAUDE_PROJECT_DIR'] ?? ''): boolean {
  if (callRoot(data, start, settings.except) !== null) return false;
  if (settings.within === null || callRoot(data, start) !== null) return true;
  return settings.outside(data, everywhere);
}

/** A hook's state file for a session, or for one of its subagents, in the temp folder. */
export const statePath = (hook: string, ...ids: string[]): string =>
  path.join(os.tmpdir(), hook, `${ids.filter((id) => id !== '').map((id) => id.replaceAll(/[^A-Za-z0-9_-]/gu, '')).join('-')}.json`);

/** The file that records the folder Serena works in for a session, since create_text_file's path is relative to it.
 * typescript-only writes it on activate_project. */
export const serenaState = (session: string): string => statePath('skippy-typescript-only', session);

interface SerenaRecord {
  project?: unknown;
}

/** The folder Serena works in for the session, or null when none was activated by path. */
export function serenaProject(session: string): string | null {
  const state = readState<SerenaRecord>(serenaState(session), {});
  return typeof state.project === 'string' ? state.project : null;
}

// Codex edits files with apply_patch, whose command is the patch text (developers.openai.com/codex/hooks, PreToolUse).
const PATCH_HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/u;

/** One file a Codex patch touches: where the file ends, whether the patch creates it there (Add File or Move to), and
 * the lines it adds and removes. */
export interface PatchFile {
  file: string;
  created: boolean;
  added: string;
  removed: string;
}

interface PatchSection {
  file: string;
  created: boolean;
  lines: string[];
  removed: string[];
}

/** Each file a Codex patch touches, as full paths from the folder it runs in. */
export function patchFiles(patch: string, cwd: string): PatchFile[] {
  const files: PatchSection[] = [];
  for (const line of patch.split('\n')) {
    const header = PATCH_HEADER.exec(line);
    const current = files.at(-1);
    if (header) {
      const [, kind, name] = header;
      const file = fullPath(String(name).trim(), cwd);
      if (kind === 'Move to' && current) Object.assign(current, { file, created: true });
      else files.push({ file, created: kind === 'Add File', lines: [], removed: [] });
    } else if (line.startsWith('+') && current) current.lines.push(line.slice(1));
    else if (line.startsWith('-') && current) current.removed.push(line.slice(1));
  }
  return files.map(({ file, created, lines, removed }) => ({ file, created, added: lines.join('\n'), removed: removed.join('\n') }));
}

/** Whether a hook has a state file. */
export const hasState = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;

/** A hook's state, its fields over the fallback's, or the fallback when it has none. */
export function readState<T extends object>(file: string, fallback: T): T {
  if (!hasState(file)) return fallback;
  const state: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  return isObject(state) ? { ...fallback, ...state } : fallback;
}

export function writeState(file: string, state: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
}

type Decision = 'allow' | 'deny' | 'ask';

interface PreToolUseDecision {
  hookEventName: 'PreToolUse';
  permissionDecision: Decision;
  permissionDecisionReason: string;
  additionalContext?: string;
}

export interface PreToolUseOutput {
  hookSpecificOutput: PreToolUseDecision;
}

export const output = (decision: Decision, reason: string): PreToolUseOutput => ({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason },
});

export interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  agent_id?: string;
  // SessionStart's source, PreCompact's trigger, and the files Claude Code names for the session.
  source?: string;
  trigger?: string;
  transcript_path?: string;
  scratchpad_dir?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  cwd?: string;
  turn_id?: string;
}

/** The vault objects that hand out an item's secret or what it is for, as bw get and the vault servers' get name them. */
export const ITEM_OBJECTS = new Set(['item', 'username', 'password', 'uri', 'totp', 'notes', 'exposed']);

// A script larger than this is not read: a hook reads it whole, in the time a tool call waits.
const SCRIPT_LIMIT = 1024 * 1024;

/** A file's text when it is a regular file no larger than SCRIPT_LIMIT that can be read, or null. */
export function scriptFile(file: string): string | null {
  try {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    return stat?.isFile() === true && stat.size <= SCRIPT_LIMIT ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** A vault item's full id. */
export const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** A tool input's field as text, or '' when it holds none. */
export const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** What a hook on an event other than PreToolUse answers: the JSON or text it prints, what it writes to stderr, and its
 * exit code. */
export interface Answer {
  stdout?: string;
  stderr?: string;
  code?: number;
}

/** Runs a hook, when the settings let it, on an event other than PreToolUse from stdin and answers as Claude Code reads it. */
export function runEvent(name: string, handle: (data: HookInput) => Answer): void {
  let answer: Answer = {};
  try {
    readSettings();
    const data: unknown = JSON.parse(fs.readFileSync(0, 'utf8'));
    if (turnedOn(name) && isObject(data)) answer = handle(data);
  } catch {
    // An exception gives no decision, as in every hook here, so a broken hook never stops a session.
  }
  if (answer.stdout !== undefined) process.stdout.write(answer.stdout);
  if (answer.stderr !== undefined) process.stderr.write(`${answer.stderr}\n`);
  process.exitCode = answer.code ?? 0;
}

/** Runs a hook on the input Claude Code or Codex sends on stdin and prints its decision, if it gives one. A name runs it
 * only when the settings let that hook run. */
export function runHook(decide: (data: HookInput) => PreToolUseOutput | null, name?: string): void {
  try {
    readSettings();
    const data: unknown = JSON.parse(fs.readFileSync(0, 'utf8'));
    const result = isObject(data) && (name === undefined || turnedOn(name)) ? decide(data) : null;
    if (result) process.stdout.write(JSON.stringify(result));
  } catch {
    // An exception gives no decision, as in every hook here, so a broken hook never stops a session. Under strict
    // the call does not run unchecked.
    const closing = settings.strict();
    if (closing !== null) process.stdout.write(JSON.stringify(output('deny', `This hook could not read the call, and here a call it could not check does not run. ${closing}`)));
  }
}

/** The file a person's own settings are read from. */
export const settingsFile = (env: NodeJS.ProcessEnv = process.env): string =>
  env['SKIPPY_CONFIG'] ?? path.join(os.homedir(), '.claude', 'skippy.json');

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);

const TEXT_SETTINGS: ('within' | 'except' | 'plugin' | 'agents' | 'records' | 'base' | 'credentials')[] =
  ['within', 'except', 'plugin', 'agents', 'records', 'base', 'credentials'];

/** Reads the settings a file can hold (README.md, Settings). A missing file leaves the defaults. */
export function loadSettings(file = settingsFile()): void {
  if (!hasState(file)) return;
  const given = readState<Record<string, unknown>>(file, {});
  for (const key of TEXT_SETTINGS) {
    if (typeof given[key] === 'string') settings[key] = given[key].replace(/^~(?=\/)/u, os.homedir());
  }
  if (typeof given['repositories'] === 'string') settings.repositories = new RegExp(given['repositories'], 'u');
  if (typeof given['chatPosts'] === 'string') settings.chatPosts = new RegExp(given['chatPosts'], 'u');
  settings.prod = strings(given['prod']);
  settings.on = strings(given['on']);
  settings.off = strings(given['off']);
}
