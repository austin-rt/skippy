// Refuses a tool call that creates a new .js, .mjs, .cjs, .jsx or .py file: code is TypeScript.
//
// PreToolUse: reads the files a call creates from a Write, an Edit or MultiEdit (which make a missing file), a Serena create_text_file, a Codex patch's Add File and Move
// to lines, and a Bash command's redirects, tee, touch, and cp or mv destination. A file counts when it does not exist
// yet, the settings do not leave its repository out (repositories), and it is not generated output: under a dist or node_modules
// folder, or ignored by git. Serena's activate_project is recorded, since create_text_file's path is relative to it.
// SessionEnd: removes that record. Any exception exits 0 with no
// decision.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commandIndex, fullPath, inFolders, type Words } from './shell-words.ts';
import { isObject, output, callRoot, runHook, statePath, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

const HOOK = 'skippy-typescript-only';
const REFUSED = /\.(?:js|mjs|cjs|jsx|py)$/u;
const GENERATED = /(?:^|\/)(?:dist|node_modules)\//u;
// Any host, since a clone for a second GitHub account names an ssh alias such as github.com-work.
export const WORK_ORIGIN = /[/:]acme\//u;
// Codex edits files with apply_patch, whose command is the patch text (developers.openai.com/codex/hooks, PreToolUse).
const PATCH_FILE = /^\*\*\* (?:Add File|Move to): (.+)$/gmu;
const SERENA = 'mcp__serena__';
// A redirect word: an optional file descriptor, then > or >>, then the file when no space follows. The words split at
// & and |, so >&1 and >| leave no file in the word.
const REDIRECT = /^\d*>>?/u;
const WRITERS = new Set(['tee', 'touch', 'cp', 'mv']);
const REASON = (file: string): string =>
  `skippy/hooks/typescript-only.ts refused this call: it creates ${file}, a new JavaScript or Python file. `
  + 'Code here is TypeScript: write it as .ts, and where a runtime loads only JavaScript, build the .js '
  + 'from the .ts with the bundler the project has. Generated output under dist/ or node_modules/, or in a path git '
  + 'ignores, passes. Where the runtime that runs the file has nothing but JavaScript or Python, ask the person to '
  + 'create the file: once it exists, writing to it passes.';

interface SerenaState {
  project: string;
}


/** The files a Bash command writes: its redirect targets, the files tee and touch name, and where cp and mv put theirs,
 * each from the folder a cd earlier in the line moved to. */
export const bashTargets = (command: string, start: string): string[] =>
  inFolders(command, start).flatMap(([words, cwd]) => commandTargets(words, cwd));

/** The files one command writes, as bashTargets reads them, from the folder it runs in. */
export function commandTargets(words: Words, cwd: string): string[] {
  const out: string[] = [];
  const operands: Words = [];
  let fileFollows = false;
  for (const [k, word] of words.entries()) {
    if (fileFollows) {
      fileFollows = false;
      continue;
    }
    const redirect = REDIRECT.exec(word);
    if (!redirect) {
      operands.push(word);
      continue;
    }
    const attached = word.slice(redirect[0].length);
    fileFollows = attached === '';
    const target = fileFollows ? words[k + 1] : attached;
    if (target !== undefined) out.push(fullPath(target, cwd));
  }
  const at = commandIndex(operands, WRITERS);
  const name = path.basename(operands[at] ?? '');
  if (!WRITERS.has(name)) return out;
  const files = operands.slice(at + 1).filter((w) => !w.startsWith('-')).map((w) => fullPath(w, cwd));
  if (name === 'tee' || name === 'touch') return [...out, ...files];
  const destination = files.pop();
  if (destination === undefined) return out;
  const intoFolder = fs.statSync(destination, { throwIfNoEntry: false })?.isDirectory() ?? false;
  return [...out, ...(intoFolder ? files.map((f) => path.join(destination, path.basename(f))) : [destination])];
}

/** The files a Codex patch adds or moves a file to. */
export const patchTargets = (patch: string, cwd: string): string[] =>
  [...patch.matchAll(PATCH_FILE)].map(([line]) => fullPath(line.slice(line.indexOf(': ') + 2).trim(), cwd));


function readSerena(session: string): string | null {
  const file = statePath(HOOK, session);
  if (!fs.existsSync(file)) return null;
  const state: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  return isObject(state) && typeof state['project'] === 'string' ? state['project'] : null;
}

/** The files a tool call creates, as full paths. Records the folder Serena works in when the call activates one. */
export function targets(data: HookInput): string[] {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  const cwd = data.cwd ?? process.cwd();
  const session = data.session_id ?? '';
  switch (tool) {
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return [fullPath(text(input['file_path']), cwd)];
    case 'Bash':
      return bashTargets(text(input['command']), cwd);
    case 'apply_patch':
      return patchTargets(text(input['command']), cwd);
    case `${SERENA}activate_project`: {
      const project = text(input['project']);
      // shortcut: a project activated by name, not path, leaves create_text_file resolving against the session's folder;
      // revisit if agents start activating Serena projects by name.
      if (project.includes('/')) {
        const state: SerenaState = { project: fullPath(project, cwd) };
        fs.mkdirSync(path.dirname(statePath(HOOK, session)), { recursive: true });
        fs.writeFileSync(statePath(HOOK, session), JSON.stringify(state));
      }
      return [];
    }
    case `${SERENA}create_text_file`:
      return [fullPath(text(input['relative_path']), readSerena(session) ?? cwd)];
    default:
      return [];
  }
}

/** The nearest folder of a path that exists, which git can run in. */
function existingFolder(file: string): string {
  let folder = path.dirname(file);
  while (!fs.existsSync(folder)) folder = path.dirname(folder);
  return folder;
}

export const git = (folder: string, ...args: string[]): SpawnSyncReturns<string> =>
  spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8' });

/** Whether creating the file is refused: a new code file that is not generated output. */
export function refused(file: string): boolean {
  if (!REFUSED.test(file) || GENERATED.test(file) || fs.existsSync(file)) return false;
  const folder = existingFolder(file);
  if (!listed(folder)) return false;
  return git(folder, 'check-ignore', '-q', '--', file).status !== 0;
}

export function decide(data: HookInput): PreToolUseOutput | null {
  const session = data.session_id ?? '';
  if (data.hook_event_name === 'SessionEnd') {
    fs.rmSync(statePath(HOOK, session), { force: true });
    return null;
  }
  if (callRoot(data) === null) return null;
  const file = targets(data).find(refused);
  return file === undefined ? null : output('deny', REASON(file));
}

if (import.meta.main) runHook(decide);
