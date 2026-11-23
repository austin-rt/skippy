// PreToolUse gate: commits and pull requests never carry Claude attribution. It denies a Bash `git commit`, `git commit
// --amend`, `gh pr create` or `gh pr edit` whose message text (inline, a heredoc, or a -F, --file or --body-file file)
// holds a Co-Authored-By trailer or a "Generated with Claude Code" line, and the GitHub MCP tools that write when their
// text holds one.
import fs from 'node:fs';
import path from 'node:path';
import { commandIndex, expanded, fullPath, type Words } from './shell-words.ts';
import { output, root, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

const ATTRIBUTION = /co-authored-by\s*:|generated with \[?claude|noreply@anthropic\.com/iu;
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env']);
const FILE_OPTIONS = new Set(['-F', '--file', '--body-file']);
// GitHub MCP tools that only read.
const GITHUB_READS = /^mcp__github__(?:get_|list_|search_|issue_read$|pull_request_read$)/u;
// The most of a message file read, in characters, as a commit or pull request message is never longer.
const MESSAGE_FILE_CHARACTERS = 20000;
// Every line break a message can hold, so an attribution line is matched on its own, and the spaces around it.
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\p{Zl}\p{Zp}]/u;
const EDGE_SPACE = /^[\s\x1c-\x1f\x85]+|[\s\x1c-\x1f\x85]+$/gu;
export const REASON = (tool: string, line: string): string =>
  `skippy/hooks/no-coauthor.ts denied this ${tool} call: its message carries AI attribution in the line \`${line}\`. Commits ` +
  "and pull requests carry none. Remove every 'Co-Authored-By' trailer and 'Generated with " +
  "Claude Code' line and run it again with the plain message. Its source is hooks/no-coauthor.ts in austin-rt/skippy.";

// A message file's text, empty when it cannot be read, or null when the message comes from standard input.
export function fileText(name: string, cwd: string): string | null {
  if (name === '-' || name === '/dev/stdin') return null;
  try {
    return Array.from(fs.readFileSync(fullPath(name, cwd), 'utf8')).slice(0, MESSAGE_FILE_CHARACTERS).join('');
  } catch {
    return '';
  }
}

export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

// The first line that carries AI attribution, or null.
export function attributionLine(texts: string[]): string | null {
  for (const piece of texts) {
    const line = piece.split(LINE_BREAK).find((l) => ATTRIBUTION.test(l));
    if (line !== undefined) return line.replace(EDGE_SPACE, '');
  }
  return null;
}

// The arguments of a git commit, gh pr create or gh pr edit, or null for any other command.
export function messageCommand(words: Words): Words | null {
  const i = commandIndex(words, new Set(['git', 'gh']));
  const first = words[i];
  if (first === undefined) return null;
  const name = path.basename(first);
  if (name === 'git') {
    let j = i + 1;
    for (const [k, word] of words.entries()) {
      if (k < j) continue;
      if (!word.startsWith('-')) break;
      j = k + (GIT_VALUE_OPTIONS.has(word) ? 2 : 1);
    }
    return words[j] === 'commit' ? words.slice(j + 1) : null;
  }
  const sub = words.slice(i + 1, i + 3).join(' ');
  return name === 'gh' && (sub === 'pr create' || sub === 'pr edit') ? words.slice(i + 3) : null;
}

// The message files a commit or pull request command reads, each as its option names it.
function messageFiles(args: Words): string[] {
  const files: string[] = [];
  args.forEach((word, i) => {
    const [option = '', ...value] = word.split('=');
    if (FILE_OPTIONS.has(option)) files.push(value.join('=') || (args[i + 1] ?? ''));
  });
  return files.filter((f) => f !== '');
}

// The message's text, and whether part of it comes from standard input, which a pipe or a heredoc fills.
function messageTexts(args: Words, cwd: string): [texts: string[], fromLine: boolean] {
  const texts = [...args];
  let fromLine = false;
  for (const name of messageFiles(args)) {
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
  let cwd = start;
  let fromLine = false;
  for (const words of expanded(line)) {
    const [first, target] = words;
    if (first === 'cd' && target !== undefined) {
      cwd = fullPath(target, cwd);
      continue;
    }
    const args = messageCommand(words);
    if (args !== null) {
      const [found, elsewhere] = messageTexts(args, cwd);
      const files = new Set(messageFiles(args).map((f) => fullPath(f, cwd)));
      const namedBefore = lines.some(([earlier, where]) => earlier.some((w) => files.has(fullPath(w.replace(/^>+/u, ''), where))));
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
  if (root(cwd) === null) return null;
  let texts: string[];
  if (tool === 'Bash') texts = bashTexts(text(data.tool_input?.['command']), cwd);
  else if (tool.startsWith('mcp__github__') && !GITHUB_READS.test(tool)) texts = strings(data.tool_input ?? {});
  else return null;
  const found = attributionLine(texts);
  return found === null ? null : output('deny', REASON(tool, found));
}
