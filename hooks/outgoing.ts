// What a tool call sends out of the Mac: a git commit, gh text, a GitHub MCP call or a chat post. The hooks that check
// outgoing text (no-secrets.ts, writing-style.ts) share this reading. Not a hook itself.
import fs from 'node:fs';
import path from 'node:path';
import { blankQuotes, commandIndex, commitWords, fullPath, GIT_VALUE_OPTIONS, inFolders, splitHeredocs, type Words } from './shell-words.ts';
import { isObject, settings, text, type HookInput } from './workspace.ts';

/** Whether a tool posts to a chat, by the names the settings give. */
export const chatPost = (tool: string): boolean => settings.chatPosts?.test(tool) ?? false;
export const MESSAGE_FILE = new Set(['-F', '--file']);
// gh's own way to set a pipeline secret, where a secret belongs.
const SETS_SECRET = /^(?:secret|variable) set\b/u;
// gh's options that name a file whose text it posts: pr and issue's --body-file and -F, release's --notes-file.
export const BODY_FILE = new Set(['--body-file', '-F', '--notes-file']);

/** A text a call posts, and for a commit's message file the folder the commit runs in. */
export interface Source {
  where: string;
  text: string;
  folder?: string;
}

/** A git commit a shell command runs: the repository it runs in, the words after commit, which hold its message,
 * joined and as they came, whether it takes only what is staged when the call starts, and whether the line points git at
 * a repository other than the folder's. */
export interface Commit {
  folder: string;
  message: string;
  options: Words;
  staged: boolean;
  elsewhere: boolean;
}

// git commit's options that take more than the index: the work tree's tracked changes or hunks picked by hand. -i and -o
// take more only with paths, which takesIndex reads.
const TAKES_MORE = new Set(['-a', '--all', '-p', '--patch', '--interactive', '--pathspec-from-file']);
// git subcommands that leave the index as they find it, so a commit after them still takes only what was staged.
const LEAVES_INDEX = new Set(['status', 'diff', 'log', 'show', 'rev-parse']);
// Other commands that change no index. Any command not here, a script or make included, may stage files.
const READS = new Set(['cd', 'pwd', 'echo', 'printf', 'true', 'test', '[', '[[', 'ls', 'cat', 'grep', 'rg', 'head', 'tail', 'wc', 'sleep',
  'date']);
// git options and environment that point it at a repository other than the folder it runs in.
const POINTS_ELSEWHERE = /^--(?:git-dir|work-tree)/u;
const ELSEWHERE_ENVIRONMENT = /(?<![\w$])GIT_(?:DIR|WORK_TREE)=/u;

/** The folder a git command runs in, after its -C options, the index of its subcommand in words, or -1, and whether
 * --git-dir or --work-tree points it at a repository other than the folder's. */
function gitSubcommand(words: Words, at: number, cwd: string): [folder: string, subcommand: number, elsewhere: boolean] {
  const rest = words.slice(at + 1);
  let folder = cwd;
  let valueNext = false;
  let elsewhere = false;
  for (const [k, word] of rest.entries()) {
    if (valueNext) {
      valueNext = false;
      continue;
    }
    if (!word.startsWith('-')) return [folder, at + 1 + k, elsewhere];
    if (word === '-C') folder = fullPath(rest[k + 1] ?? '.', folder);
    elsewhere ||= POINTS_ELSEWHERE.test(word);
    valueNext = GIT_VALUE_OPTIONS.has(word);
  }
  return [folder, -1, elsewhere];
}

/** Whether a commit's words take only the index: no option that takes more and no path. */
function takesIndex(options: Words): boolean {
  const [found, paths] = commitWords(options);
  return paths.length === 0 && found.every(([name]) => !TAKES_MORE.has(name));
}

export interface Outgoing {
  commits: Commit[];
  texts: Source[];
}

/** The commit a git command runs, or null when it runs no commit. indexChanged says whether an earlier command of the
 * line may have changed the index, since a hook reads the line before any of it runs. */
export function commitOf(words: Words, at: number, cwd: string, indexChanged = false, pointed = false): Commit | null {
  const [folder, subcommand, option] = gitSubcommand(words, at, cwd);
  if (words[subcommand] !== 'commit') return null;
  const options = words.slice(subcommand + 1);
  const elsewhere = pointed || option;
  return { folder, message: options.join(' '), options, staged: !elsewhere && !indexChanged && takesIndex(options), elsewhere };
}

/** The text of each file an option of words names, as the options set says, or as --name=file. */
function namedFiles(words: Words, options: Set<string>, joined: RegExp, cwd: string, kind: string): Source[] {
  const sources: Source[] = [];
  for (const [k, word] of words.entries()) {
    const file = options.has(word) ? words[k + 1] : joined.exec(word)?.[1];
    const full = file === undefined ? '' : fullPath(file, cwd);
    if (full !== '' && fs.statSync(full, { throwIfNoEntry: false })?.isFile()) {
      sources.push({ where: `the ${kind} ${path.basename(full)}`, text: fs.readFileSync(full, 'utf8') });
    }
  }
  return sources;
}

/** What a gh command would post: its words and the file its --body-file names. */
const ghSources = (words: Words, at: number, cwd: string): Source[] => [
  { where: 'the gh command', text: words.slice(at + 1).join(' ') },
  ...namedFiles(words, BODY_FILE, /^--(?:body|notes)-file=(.+)$/u, cwd, 'file'),
];

/** What a shell command would commit or post, reading cd to follow the folder later commands run in. */
export function bashOutgoing(command: string, cwd: string): Outgoing {
  const sent: Outgoing = { commits: [], texts: [] };
  let indexChanged = false;
  // Read outside quotes and heredoc bodies, so a commit message that names GIT_DIR= sets nothing.
  const pointed = ELSEWHERE_ENVIRONMENT.test(blankQuotes(splitHeredocs(command)[0], true)[0]);
  for (const [words, folder] of inFolders(command, cwd)) {
    const at = commandIndex(words, new Set(['git', 'gh']));
    const name = path.basename(words[at] ?? '');
    if (name === 'gh' && !SETS_SECRET.test(words.slice(at + 1, at + 3).join(' '))) sent.texts.push(...ghSources(words, at, folder));
    else if (name !== 'git' && name !== 'gh') indexChanged ||= !READS.has(name);
    else if (name === 'git') {
      const commit = commitOf(words, at, folder, indexChanged, pointed);
      if (commit !== null) {
        sent.commits.push(commit);
        sent.texts.push(...namedFiles(words, MESSAGE_FILE, /^--file=(.+)$/u, commit.folder, 'message file')
          .map((source) => (commit.elsewhere ? source : { ...source, folder: commit.folder })));
      }
      indexChanged ||= !LEAVES_INDEX.has(words[gitSubcommand(words, at, folder)[1]] ?? '');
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
