// What a tool call sends out of the Mac: a git commit, gh text, a GitHub MCP call or a chat post. The hooks that check
// outgoing text (no-secrets.ts, writing-style.ts) share this reading. Not a hook itself.
import fs from 'node:fs';
import path from 'node:path';
import { commandIndex, fullPath, inFolders, type Words } from './shell-words.ts';
import { isObject, settings, text, type HookInput } from './workspace.ts';

/** Whether a tool posts to a chat, by the names the settings give. */
export const chatPost = (tool: string): boolean => settings.chatPosts?.test(tool) ?? false;
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
export const MESSAGE_FILE = new Set(['-F', '--file']);
// gh's own way to set a pipeline secret, where a secret belongs.
const SETS_SECRET = /^(?:secret|variable) set\b/u;
// gh's options that name a file whose text it posts: pr and issue's --body-file and -F, release's --notes-file.
export const BODY_FILE = new Set(['--body-file', '-F', '--notes-file']);

export interface Source {
  where: string;
  text: string;
}

/** A git commit a shell command runs: the repository it runs in, whether -a takes the tracked changes too, and the
 * words after commit, which hold its message. */
export interface Commit {
  folder: string;
  allTracked: boolean;
  message: string;
}

export interface Outgoing {
  commits: Commit[];
  texts: Source[];
}

/** The commit a git command runs, or null when it runs no commit. */
function commitOf(words: Words, at: number, cwd: string): Commit | null {
  const rest = words.slice(at + 1);
  let folder = cwd;
  let valueNext = false;
  let subcommand = -1;
  for (const [k, word] of rest.entries()) {
    if (valueNext) {
      valueNext = false;
      continue;
    }
    if (!word.startsWith('-')) {
      subcommand = k;
      break;
    }
    if (word === '-C') folder = fullPath(rest[k + 1] ?? '.', folder);
    valueNext = GIT_OPTIONS_WITH_VALUE.has(word);
  }
  if (rest[subcommand] !== 'commit') return null;
  const options = rest.slice(subcommand + 1);
  return { folder, allTracked: options.some((w) => ALL_TRACKED.test(w)), message: options.join(' ') };
}

/** What a gh command would post: its words and the file its --body-file names. */
function ghSources(words: Words, at: number, cwd: string): Source[] {
  const sources = [{ where: 'the gh command', text: words.slice(at + 1).join(' ') }];
  for (const [k, word] of words.entries()) {
    const file = BODY_FILE.has(word) ? words[k + 1] : /^--(?:body|notes)-file=(.+)$/u.exec(word)?.[1];
    const full = file === undefined ? '' : fullPath(file, cwd);
    if (full !== '' && fs.statSync(full, { throwIfNoEntry: false })?.isFile()) {
      sources.push({ where: `the file ${path.basename(full)}`, text: fs.readFileSync(full, 'utf8') });
    }
  }
  return sources;
}

/** What a shell command would commit or post, reading cd to follow the folder later commands run in. */
export function bashOutgoing(command: string, cwd: string): Outgoing {
  const sent: Outgoing = { commits: [], texts: [] };
  for (const [words, folder] of inFolders(command, cwd)) {
    const at = commandIndex(words, new Set(['git', 'gh']));
    const name = path.basename(words[at] ?? '');
    if (name === 'gh' && !SETS_SECRET.test(words.slice(at + 1, at + 3).join(' '))) sent.texts.push(...ghSources(words, at, folder));
    else if (name === 'git') {
      const commit = commitOf(words, at, folder);
      if (commit !== null) sent.commits.push(commit);
    }
  }
  return sent;
}

/** Every string in a tool's input, however deep. */
export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return isObject(value) ? Object.values(value).flatMap(strings) : [];
}

export function outgoing(data: HookInput): Outgoing {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  if (tool === 'Bash') return bashOutgoing(text(input['command']), data.cwd ?? process.cwd());
  if (tool.startsWith('mcp__github__')) return { commits: [], texts: [{ where: 'the GitHub call', text: strings(input).join('\n') }] };
  if (CHAT_POST.test(tool)) return { commits: [], texts: [{ where: 'the chat post', text: strings(input).join('\n') }] };
  return { commits: [], texts: [] };
}
