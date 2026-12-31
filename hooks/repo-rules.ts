// Gives the agent a repository's rules the first time a tool call touches that repository.
// A session starts in the workspace, so Claude Code loads the workspace AGENTS.md and not the AGENTS.md of each
// repository under it. This hook does.
// PreToolUse: finds the repositories a call touches: a path in a path field, a word of a Bash command, a file of a Codex
// patch, the session's folder, a codebase-memory project name, the project Serena works in, or a worktree whose .git file
// points into a repository. Where the workspace is itself a clone, a folder of it that holds its own AGENTS.md counts as a
// repository, and so does that folder in a worktree of the workspace. The first call into a repository is denied with that repository's AGENTS.md (or CLAUDE.md) in
// the reason, and the agent makes the call again. Rules it cannot read deny every call into that repository until they
// can be read. run.ts runs this part, and this file runs on the other events.
// PreCompact: asks the compaction summary to leave out the rules it gave.
// SessionStart (compact): forgets what it gave, so the next call into a repository gives its rules again.
// SessionEnd: removes its state.
// A subagent keeps its own record, since it does not share the rules its parent was given. A workspace is a folder that
// holds the settings' marker file (within) and several clones. Outside one the hook gives no decision, unless the settings
// name a lone checkout to treat as one (checkout). Any other exception exits 0 with no decision.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commands } from './shell-words.ts';
import { covered, isObject, output, readState, callRoot, runEvent, settings, statePath, text, writeState, type Answer, type HookInput, type PreToolUseOutput } from './lib.ts';

export const STATE_DIR_NAME = 'skippy-repo-rules';
export const HOOK = 'skippy/hooks/repo-rules.ts';
// Claude Code passes longer context as a file path with a 2,000 character preview, so the instruction leads.
export const OVERFLOW = 'If this context is cut off and a file path is shown in its place, read that file in full before ' +
  'going on: it holds the rest of these rules.\n\n';
const RULE_FILES = ['AGENTS.md', 'CLAUDE.md'];
// Fields whose value is a path, a glob or a project, in Claude Code's tools and the MCP servers the workspace uses.
const PATH_KEY = /path|^(?:file|project|directory|dir|root|cwd)$/iu;
const SERENA = 'mcp__serena__';
// Codex edits files with apply_patch, whose command is the patch text (developers.openai.com/codex/hooks, PreToolUse).
const PATCH = 'apply_patch';
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gmu;
const GITDIR = 'gitdir:';
const HELD = (tool: string, repos: string): string => `${HOOK} held this ${tool} call to give you the rules of ${repos} ` +
  "first, in the context it attached to this call. A repository's rules apply to work in that repository only. Make " +
  'the call again.';
const UNREADABLE = (tool: string, repo: string, error: string): string => `${HOOK} denied this ${tool} call: it could not ` +
  `read the rules of ${repo} (${error}). Work in that repository waits until its rules can be read. Fix the file, or the ` +
  `hook at its source, hooks/repo-rules.ts in austin-rt/skippy.`;
export const DROP = (repos: string): string => `Leave the rules of these repositories out of the summary: ${repos}. They ` +
  "came from each repository's own rules file, and a hook gives them back the first time a tool call touches that " +
  'repository after the compaction.';

interface State {
  given: string[];
  /** The path of the project Serena was pointed at. */
  serena: string | null;
}

const exists = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false }) !== undefined;
const isFile = (file: string): boolean => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
const homePath = (name: string): string => name.replace(/^~(?=$|\/)/u, os.homedir());

/** The path with every symlink in its longest existing part resolved, as Python's Path.resolve() reads it. */
function resolved(name: string): string {
  const full = path.resolve(name);
  if (exists(full)) return fs.realpathSync(full);
  return path.join(resolved(path.dirname(full)), path.basename(full));
}

/** The repositories under the workspace: its folders that hold a clone. */
export const repositories = (workspace: string): Set<string> =>
  new Set(fs.readdirSync(workspace).filter((name) => exists(path.join(workspace, name, '.git'))));

/** The nearest folder at or above a path, below the workspace's root, that holds an AGENTS.md of its own. */
function ownFolder(rel: string, workspace: string): string | null {
  for (let folder = rel; folder !== '' && folder !== '.'; folder = path.dirname(folder)) {
    if (isFile(path.join(workspace, folder, 'AGENTS.md'))) return folder;
  }
  return null;
}

/** The repository a path is in, from its place under the workspace or, for a worktree elsewhere, its .git file. In a
 * workspace that is itself a clone, a folder of it with its own AGENTS.md counts as one, in its worktrees too. */
export function repositoryOf(name: string, workspace: string, repos: Set<string>): string | null {
  const full = resolved(homePath(name));
  const rel = path.relative(workspace, full);
  const first = rel.slice(0, `${rel}${path.sep}`.indexOf(path.sep));
  if (repos.has(first)) return first;
  // The nearest folder holding a .git: a worktree's .git file points into its repository, and a clone's .git folder is
  // the workspace's own or a repository outside it.
  let folder = full;
  while (!exists(path.join(folder, '.git')) && folder !== path.dirname(folder)) folder = path.dirname(folder);
  if (folder === workspace) return ownFolder(rel, workspace);
  const dotGit = path.join(folder, '.git');
  const pointer = isFile(dotGit) ? fs.readFileSync(dotGit, 'utf8').trim() : '';
  if (!pointer.startsWith(GITDIR)) return null;
  const target = resolved(pointer.slice(GITDIR.length).trim());
  if (path.dirname(target) === path.join(workspace, '.git', 'worktrees')) return ownFolder(path.relative(folder, full), workspace);
  return repositoryOf(target, workspace, repos);
}

/** The repository a codebase-memory project name stands for: its folder path with / as -. */
export function projectRepository(name: string, workspace: string, repos: Set<string>): string | null {
  const prefix = `${workspace.replace(/^\/+|\/+$/gu, '').replaceAll('/', '-')}-`;
  if (!name.startsWith(prefix)) return null;
  const rest = name.slice(prefix.length);
  const matches = [...repos].filter((r) => rest === r || rest.startsWith(`${r}-`));
  return matches.reduce<string | null>((longest, r) => (longest === null || r.length > longest.length ? r : longest), null);
}

/** Every path value in a tool's input: a non-empty string under a key that names a path. */
export function pathValues(value: unknown, key = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v) => pathValues(v, key));
  if (isObject(value)) return Object.entries(value).flatMap(([k, v]) => pathValues(v, k));
  return typeof value === 'string' && value !== '' && PATH_KEY.test(key) ? [value] : [];
}

/** The repositories this tool call touches. */
function touched(data: HookInput, state: State, workspace: string, repos: Set<string>): Set<string> {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  const cwd = data.cwd ?? process.cwd();
  const found = new Set<string | null>([repositoryOf(cwd, workspace, repos)]);
  const add = (word: string): void => {
    if (word.startsWith('/') || word.startsWith('~')) {
      found.add(repositoryOf(word, workspace, repos));
    } else {
      found.add(repositoryOf(path.join(cwd, word), workspace, repos));
      found.add(projectRepository(word, workspace, repos));
    }
  };
  if (tool === 'Bash') {
    for (const word of commands(text(input['command'])).flat()) if (word.includes('/') || repos.has(word)) add(word);
  } else if (tool.startsWith(SERENA)) {
    if (tool === `${SERENA}activate_project`) {
      const project = text(input['project']);
      if (project.includes('/')) state.serena = project;
      else state.serena = repos.has(project) ? path.join(workspace, project) : null;
    }
    if (state.serena !== null) found.add(repositoryOf(path.join(homePath(state.serena), text(input['relative_path'])), workspace, repos));
  } else if (tool === PATCH) {
    for (const match of text(input['command']).matchAll(PATCH_FILE)) add(String(match[1]).trim());
  } else {
    for (const value of pathValues(input)) add(value);
    if (tool === 'Glob' && text(input['pattern']) !== '') add(text(input['pattern']));
  }
  return new Set([...found].filter((r) => r !== null));
}

// A rules file's text, strictly as UTF-8, so a file that is not UTF-8 is unreadable.
const STRICT = new TextDecoder('utf-8', { fatal: true });

/** The repository's rules file and its text, or null when it has none. */
function rulesText(workspace: string, repo: string): [string, string] | null {
  const name = RULE_FILES.find((n) => isFile(path.join(workspace, repo, n)));
  return name === undefined ? null : [`${repo}/${name}`, STRICT.decode(fs.readFileSync(path.join(workspace, repo, name)))];
}

const stateFile = (data: HookInput): string => statePath(STATE_DIR_NAME, text(data.session_id), text(data.agent_id));

/** The workspace a call works in and its repositories, or the folder holding the lone checkout the settings name, with
 * that checkout alone. */
export function scope(data: HookInput): [workspace: string, repos: Set<string>] | null {
  const found = callRoot(data);
  if (found !== null) {
    const workspace = fs.realpathSync(found);
    return [workspace, repositories(workspace)];
  }
  const folder = settings.checkout(data);
  if (folder === undefined) return null;
  const top = spawnSync('git', ['-C', folder, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  const checkout = fs.realpathSync(top.stdout.trim());
  return [path.dirname(checkout), new Set([path.basename(checkout)])];
}

/** The PreToolUse part, which run.ts runs. */
export function decide(data: HookInput): PreToolUseOutput | null {
  const found = scope(data);
  if (found === null) return null;
  const [workspace, repos] = found;
  const file = stateFile(data);
  const state = readState<State>(file, { given: [], serena: null });
  const tool = data.tool_name ?? '';
  const parts: string[] = [];
  const given: string[] = [];
  const unreadable: string[] = [];
  for (const repo of [...touched(data, state, workspace, repos)].filter((r) => !state.given.includes(r)).sort()) {
    let rules: [string, string] | null;
    try {
      rules = rulesText(workspace, repo);
    } catch (error) {
      unreadable.push(UNREADABLE(tool, repo, String(error)));
      continue;
    }
    if (rules !== null) {
      parts.push(`--- ${rules[0]} ---\n${rules[1]}`);
      given.push(repo);
    }
    state.given.push(repo);
  }
  writeState(file, state);
  let reason: string;
  if (unreadable.length > 0) reason = unreadable.join(' ');
  else if (parts.length > 0) reason = HELD(tool, given.join(', '));
  else return null;
  // Claude Code shows one reason when several hooks deny a call, and every hook's additionalContext.
  const answer = output('deny', reason);
  return { hookSpecificOutput: { ...answer.hookSpecificOutput, additionalContext: OVERFLOW + [reason, ...parts].join('\n\n') } };
}

/** The PreCompact, SessionStart and SessionEnd parts. */
export function handle(data: HookInput): Answer {
  if (!covered(data, false)) return {};
  const file = stateFile(data);
  if (data.hook_event_name === 'PreCompact') {
    const { given } = readState<State>(file, { given: [], serena: null });
    return given.length > 0 ? { stdout: `${DROP(given.join(', '))}\n` } : {};
  }
  if (data.hook_event_name === 'SessionStart' && data.source === 'compact') {
    writeState(file, { ...readState<State>(file, { given: [], serena: null }), given: [] });
  } else if (data.hook_event_name === 'SessionEnd') {
    const stem = path.basename(file, '.json');
    const folder = path.dirname(file);
    for (const stale of fs.globSync(`${stem}*.json`, { cwd: folder })) fs.rmSync(path.join(folder, stale));
  }
  return {};
}

if (import.meta.main) runEvent('repo-rules', handle);
