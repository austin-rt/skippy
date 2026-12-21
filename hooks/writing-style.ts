// Refuses an em dash, a semicolon, a bare citation or a listed hedge in what an agent writes for a person, as the
// Writing style rules ban them: a commit message, the title and body of gh text, a GitHub MCP call's title, body or
// message, and a chat post.
//
// PreToolUse: reads git commit's -m and -F text, gh pr, issue and release create, edit, comment and review titles,
// bodies, notes and body files, gh api's body, title and message fields, the same fields of a GitHub MCP call, and a chat
// post's text. Code spans, code blocks and quoted lines are left out, since they quote rather than write. A commit
// message cannot render a link, so there a bare #N passes beside a URL, and a URL passes. A closing keyword's #N passes,
// since GitHub reads only that form. Any exception exits 0 with no
// decision.
import fs from 'node:fs';
import path from 'node:path';
import { BODY_FILE, chatPost, MESSAGE_FILE } from './outgoing.ts';
import { commandIndex, fullPath, inFolders, type Words } from './shell-words.ts';
import { output, callRoot, runHook, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

const HEDGES = /\b(?:genuinely|honestly|worth noting)\b/iu;
const CODE_BLOCK = /^```.*?^```/gmsu;
const CODE_SPAN = /`[^`\n]*`/gu;
const QUOTED_LINE = /^>.*$/gmu;
const LINK = /\[([^\]]*)\]\([^)]*\)/gu;
const ISSUE = /(?:^|[^\w/])((?:[\w.-]+\/[\w.-]+)?#\d+)\b/u;
const URL = /\bhttps?:\/\/\S+/u;
// GitHub links a closing keyword to its issue only as a plain #N (docs.github.com, Linking a pull request to an issue).
const CLOSING = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+(?:[\w.-]+\/[\w.-]+)?#\d+/giu;
const GH_TEXT = /^(?:pr|issue|release) (?:create|edit|comment|review)$/u;
const GH_TEXT_OPTIONS = new Set(['--title', '-t', '--body', '-b', '--notes', '-n']);
const GH_API_FIELD = /^(?:body|title|message)=(.*)$/su;
const GH_API_FIELD_OPTIONS = new Set(['-f', '--raw-field', '-F', '--field']);
const COMMIT_TEXT_OPTIONS = new Set(['-m', '--message']);
// A cluster of git's short options that ends in m, such as -am, takes the message as the next word.
const MESSAGE_CLUSTER = /^-[a-zA-Z]+m$/u;
const GITHUB_FIELDS = ['title', 'body', 'message'];
const CHAT_FIELDS = ['text', 'msg', 'description'];
const REASON = (found: string, where: string): string =>
  `skippy/hooks/writing-style.ts refused this call: ${where} has ${found}, which the Writing style rules ban. Use a full `
  + 'stop and a new sentence or a comma for a dash or a semicolon, make each issue, pull request or URL an inline '
  + 'markdown link on the citation itself, an issue or pull request followed by a hyphen and its title, and delete a hedge. Code spans, code blocks and quoted lines are not read. '
  + 'Then make the call again.';

/** A piece of prose an agent writes, and whether it renders markdown links. */
export interface Prose {
  where: string;
  text: string;
  markdown: boolean;
}

/** The text with what it quotes rather than writes left out: code blocks, code spans and quoted lines. */
const written = (value: string): string =>
  value.replaceAll(CODE_BLOCK, '').replaceAll(CODE_SPAN, '').replaceAll(QUOTED_LINE, '');

/** What the prose has that the Writing style rules ban, or null. */
export function banned(prose: Prose): string | null {
  const own = written(prose.text);
  if (own.includes('—')) return 'an em dash';
  if (own.includes(';')) return 'a semicolon';
  const hedge = HEDGES.exec(own);
  if (hedge) return `the hedge "${hedge[0]}"`;
  const unlinked = own.replaceAll(LINK, '').replaceAll(CLOSING, '');
  for (const line of unlinked.split('\n')) {
    const issue = ISSUE.exec(line);
    if (issue && !(!prose.markdown && URL.test(line))) return `a bare citation, ${String(issue[1])}`;
    if (prose.markdown && URL.test(line)) return 'a raw URL';
  }
  return null;
}

/** The text of the file an option names, or for -, standard input, the body of the heredoc in the same words. */
const fileText = (file: string, words: Words, cwd: string): string | null => {
  if (file === '-') return words.find((_word, k) => words[k - 1] === '<<') ?? null;
  const full = fullPath(file, cwd);
  return fs.statSync(full, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(full, 'utf8') : null;
};

/** The value after each option of a set, or after --option=, from the words. */
function values(words: Words, options: Set<string>): string[] {
  const found: string[] = [];
  for (const [k, word] of words.entries()) {
    const next = words[k + 1];
    if (options.has(word) && next !== undefined) found.push(next);
    const joined = /^(--[\w-]+)=(.*)$/su.exec(word);
    if (joined && options.has(String(joined[1]))) found.push(String(joined[2]));
  }
  return found;
}

/** The prose a gh command posts: its text options and files, or gh api's body, title and message fields. */
function ghProse(words: Words, cwd: string): Prose[] {
  const prose = (value: string): Prose => ({ where: 'the gh text', text: value, markdown: true });
  if (GH_TEXT.test(words.slice(0, 2).join(' '))) {
    const files = values(words, BODY_FILE).map((file) => fileText(file, words, cwd)).filter((t) => t !== null);
    return [...values(words, GH_TEXT_OPTIONS), ...files].map(prose);
  }
  if (words[0] !== 'api') return [];
  return values(words, GH_API_FIELD_OPTIONS).flatMap((field) => {
    const value = GH_API_FIELD.exec(field)?.[1];
    if (value === undefined) return [];
    const file = value.startsWith('@') ? fileText(value.slice(1), words, cwd) : value;
    return file === null ? [] : [prose(file)];
  });
}

/** The prose a git commit writes: its -m texts and its -F file. */
function commitProse(words: Words, cwd: string): Prose[] {
  const commit = words.indexOf('commit');
  if (commit < 0) return [];
  const rest = words.slice(commit + 1).map((word) => (MESSAGE_CLUSTER.test(word) ? '-m' : word));
  const files = values(rest, MESSAGE_FILE).map((file) => fileText(file, rest, cwd)).filter((t) => t !== null);
  const message = [...values(rest, COMMIT_TEXT_OPTIONS), ...files].join('\n\n');
  return message === '' ? [] : [{ where: 'the commit message', text: message, markdown: false }];
}

/** The prose a shell command writes, reading cd to follow the folder later commands run in. */
export function bashProse(command: string, start: string): Prose[] {
  const found: Prose[] = [];
  for (const [words, cwd] of inFolders(command, start)) {
    const at = commandIndex(words, new Set(['git', 'gh']));
    const name = path.basename(words[at] ?? '');
    const rest = words.slice(at + 1);
    if (name === 'gh') found.push(...ghProse(rest, cwd));
    else if (name === 'git') found.push(...commitProse(rest, cwd));
  }
  return found;
}

/** The prose fields of a tool's input that hold text. */
const fields = (input: Record<string, unknown>, names: string[], where: string): Prose[] =>
  names.map((name) => text(input[name])).filter(Boolean).map((value) => ({ where, text: value, markdown: true }));

export function prose(data: HookInput): Prose[] {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  if (tool === 'Bash') return bashProse(text(input['command']), data.cwd ?? process.cwd());
  if (tool.startsWith('mcp__github__')) return fields(input, GITHUB_FIELDS, 'the GitHub call');
  if (CHAT_POST.test(tool)) return fields(input, CHAT_FIELDS, 'the chat post');
  return [];
}

export function decide(data: HookInput): PreToolUseOutput | null {
  if (callRoot(data) === null) return null;
  for (const piece of prose(data)) {
    const found = banned(piece);
    if (found !== null) return output('deny', REASON(found, piece.where));
  }
  return null;
}

if (import.meta.main) runHook(decide);
