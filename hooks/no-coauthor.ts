// PreToolUse gate: commits and pull requests never carry Claude attribution. It denies a Bash `git commit`, `git commit
// --amend`, `gh pr create` or `gh pr edit` whose message text (inline, a heredoc, or a -F, --file or --body-file file)
// holds a Co-Authored-By or Claude-Session trailer, a link to a Claude session or a "Generated with Claude Code" line, and
// the GitHub MCP tools that write when their text holds one.
import fs from 'node:fs';
import path from 'node:path';
import { BODY_FILE, MESSAGE_FILE, strings } from './outgoing.ts';
import { commandIndex, COMMIT_ATTACHED_LETTERS, COMMIT_VALUE_LETTERS, fullPath, GIT_VALUE_OPTIONS, inFolders, SPACE, WRITES,
  type Words } from './shell-words.ts';
import { output, covered, text, type HookInput, type PreToolUseOutput } from './lib.ts';

// The i of with and anthropic also matches the dotted İ and the dotless ı, which the u flag's case folding leaves apart.
const ATTRIBUTION = new RegExp(String.raw`(?:co-authored-by|claude-session)${SPACE}*:|claude\.ai/code/session|generated w[i\u{130}\u{131}]th \[?claude|noreply@anthrop[i\u{130}\u{131}]c\.com`, 'iu');
const FILE_OPTIONS = new Set([...MESSAGE_FILE, ...BODY_FILE]);
// How a command's short options take a value: the letters that take one, and whether an = after the letter is left
// out of the value when something follows it, as gh's pflag does and git does not (git reads -F=x as the file =x, and
// gh reads -F= as the file =).
interface ShortOptions {
  valueLetters: string;
  equalsSeparates: boolean;
}
const GIT_COMMIT_SHORT: ShortOptions = { valueLetters: COMMIT_VALUE_LETTERS + COMMIT_ATTACHED_LETTERS, equalsSeparates: false };
// gh pr create's and gh pr edit's short options that take a value (gh help pr create, gh help pr edit).
const GH_PR_SHORT: ShortOptions = { valueLetters: 'aBbFHlmprRTt', equalsSeparates: true };
// GitHub MCP tools that only read.
const GITHUB_READS = /^mcp__github__(?:get_|list_|search_|issue_read$|pull_request_read$)/u;
// The most of a message file read, in characters, as a commit or pull request message is never longer, and the bytes
// that hold that many characters at four bytes each.
const MESSAGE_FILE_CHARACTERS = 20000;
const MESSAGE_FILE_BYTES = MESSAGE_FILE_CHARACTERS * 4;
// Every line break a message can hold, so an attribution line is matched on its own.
const LINE_BREAK = /[\n\r\v\f\x1c-\x1e\x85\p{Zl}\p{Zp}]/u;
const EDGE_SPACE = new RegExp(`^${SPACE}+|${SPACE}+$`, 'gu');
const REASON = (tool: string, line: string): string =>
  `skippy/hooks/no-coauthor.ts denied this ${tool} call: its message carries AI attribution in the line \`${line}\`. Commits ` +
  "and pull requests carry none. Remove every 'Co-Authored-By' and 'Claude-Session' trailer and 'Generated with " +
  "Claude Code' line and run it again with the plain message. Its source is hooks/no-coauthor.ts in austin-rt/skippy.";

// U+FFFD as a file's own bytes, which stays, unlike the U+FFFD a byte that is not UTF-8 decodes to.
const REPLACEMENT = Buffer.from([0xef, 0xbf, 0xbd]);

// Bytes as UTF-8, a byte that is not UTF-8 read as nothing.
function decoded(bytes: Buffer): string {
  const parts: string[] = [];
  let at = 0;
  for (let next = bytes.indexOf(REPLACEMENT); next >= 0; next = bytes.indexOf(REPLACEMENT, at)) {
    parts.push(bytes.subarray(at, next).toString('utf8'));
    at = next + REPLACEMENT.length;
  }
  parts.push(bytes.subarray(at).toString('utf8'));
  return parts.map((part) => part.replace(/\u{FFFD}/gu, '')).join('\u{FFFD}');
}

// The first bytes of a file, as many as MESSAGE_FILE_CHARACTERS can take.
function head(full: string): Buffer {
  const fd = fs.openSync(full, 'r');
  try {
    const bytes = Buffer.alloc(MESSAGE_FILE_BYTES);
    return bytes.subarray(0, fs.readSync(fd, bytes, 0, bytes.length, 0));
  } finally {
    fs.closeSync(fd);
  }
}

// A message file's text, empty when it is no regular file or cannot be read, or null when the message comes from
// standard input. A CRLF reads as one line break and a byte that is not UTF-8 as nothing.
export function fileText(name: string, cwd: string): string | null {
  if (name === '-' || name === '/dev/stdin') return null;
  const full = fullPath(name, cwd);
  try {
    if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) return '';
    const read = decoded(head(full)).replaceAll('\r\n', '\n');
    return Array.from(read).slice(0, MESSAGE_FILE_CHARACTERS).join('');
  } catch {
    return '';
  }
}

// The first line that carries AI attribution, or null.
export function attributionLine(texts: string[]): string | null {
  for (const piece of texts) {
    const line = piece.split(LINE_BREAK).find((l) => ATTRIBUTION.test(l));
    if (line !== undefined) return line.replace(EDGE_SPACE, '');
  }
  return null;
}

// The arguments of a git commit, gh pr create or gh pr edit, with the folder it reads a relative message file from and
// how its short options take a value, or null for any other command.
function messageCommand(words: Words, cwd: string): [args: Words, folder: string, short: ShortOptions] | null {
  const i = commandIndex(words, new Set(['git', 'gh']));
  const first = words[i];
  if (first === undefined) return null;
  const name = path.basename(first);
  if (name === 'git') {
    let folder = cwd;
    let j = i + 1;
    for (const [k, word] of words.entries()) {
      if (k < j) continue;
      if (!word.startsWith('-')) break;
      if (word === '-C') folder = fullPath(words[k + 1] ?? '.', folder);
      j = k + (GIT_VALUE_OPTIONS.has(word) ? 2 : 1);
    }
    return words[j] === 'commit' ? [words.slice(j + 1), folder, GIT_COMMIT_SHORT] : null;
  }
  const sub = words.slice(i + 1, i + 3).join(' ');
  return name === 'gh' && (sub === 'pr create' || sub === 'pr edit') ? [words.slice(i + 3), cwd, GH_PR_SHORT] : null;
}

// The message files a commit or pull request command reads, each as its option names it: a long option with its value
// after = or in the next word, or -F in a cluster of short options, where the first letter that takes a value takes the
// rest of the word or the next one.
function messageFiles(args: Words, short: ShortOptions): string[] {
  const files: string[] = [];
  args.forEach((word, i) => {
    if (word.startsWith('--')) {
      const [option = '', ...value] = word.split('=');
      if (FILE_OPTIONS.has(option)) files.push(value.join('=') || (args[i + 1] ?? ''));
    } else if (word.startsWith('-')) {
      let at = 1;
      while (at < word.length && !short.valueLetters.includes(word.charAt(at))) at += 1;
      const attached = word.slice(at + 1);
      const value = short.equalsSeparates && attached.length > 1 && attached.startsWith('=') ? attached.slice(1) : attached;
      if (word.charAt(at) === 'F') files.push(value || (args[i + 1] ?? ''));
    }
  });
  return files.filter((f) => f !== '');
}

// The message's text, and whether part of it comes from standard input, which a pipe or a heredoc fills.
function messageTexts(args: Words, cwd: string, short: ShortOptions): [texts: string[], fromLine: boolean] {
  const texts = [...args];
  let fromLine = false;
  for (const name of messageFiles(args, short)) {
    const found = fileText(name, cwd);
    if (found === null) fromLine = true;
    else texts.push(found);
  }
  return [texts, fromLine];
}

// The message text of every commit or pull request command in a shell line, a heredoc that feeds one included. When
// the message comes from standard input, or from a file the line writes or names before the commit, the line's other
// commands count too. Paths are compared from the folder each command runs in, so ./m.txt names m.txt.
export function bashTexts(line: string, start: string): string[] {
  const texts: string[] = [];
  const lines: [Words, string][] = [];
  let fromLine = false;
  for (const [words, cwd] of inFolders(line, start)) {
    const command = messageCommand(words, cwd);
    if (command !== null) {
      const [args, folder, short] = command;
      const [found, elsewhere] = messageTexts(args, folder, short);
      const files = new Set(messageFiles(args, short).map((f) => fullPath(f, folder)));
      const namedBefore = lines.some(([earlier, where]) => earlier.some((w) => files.has(fullPath(w.replace(WRITES, ''), where))));
      texts.push(...found);
      fromLine = fromLine || elsewhere || namedBefore;
    }
    lines.push([words, cwd]);
  }
  return fromLine ? [...texts, ...lines.flatMap(([words]) => words)] : texts;
}

export function decide(data: HookInput): PreToolUseOutput | null {
  const tool = data.tool_name ?? '';
  const cwd = data.cwd ?? process.cwd();
  if (!covered(data, true)) return null;
  let texts: string[];
  if (tool === 'Bash') texts = bashTexts(text(data.tool_input?.['command']), cwd);
  else if (tool.startsWith('mcp__github__') && !GITHUB_READS.test(tool)) texts = strings(data.tool_input ?? {});
  else return null;
  const found = attributionLine(texts);
  return found === null ? null : output('deny', REASON(tool, found));
}
