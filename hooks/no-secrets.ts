// Refuses a commit, GitHub text or chat post that carries a credential: secrets live in the team's vault.
//
// PreToolUse: reads a git commit's staged added lines (and the tracked changes too with -a) and its message, a gh
// command's words and its --body-file, every text field of a GitHub MCP tool, and a chat post or upload. It refuses on
// the first credential shape it finds and names the kind and where, never the value. Outside an acme workspace it
// gives no decision. Any exception exits 0 with no decision.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commandIndex, expanded, fullPath, type Words } from './shell-words.ts';
import { isObject, output, root, runHook, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

// Credentials that carry a fixed prefix or frame, after gitleaks' default rules (github.com/gitleaks/gitleaks,
// config/gitleaks.toml). A secret with no shape of its own, such as a password, is left to the person.
const CREDENTIALS: [kind: string, shape: RegExp][] = [
  ['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{82})\b/u],
  ['an AWS access key id', /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/u],
  ['a private key', /-----BEGIN[ A-Z0-9_-]{0,100}PRIVATE KEY(?: BLOCK)?-----/u],
  ['a Slack token', /\bxox[baprs]-[0-9A-Za-z-]{10,}/u],
  ['a Stripe key', /\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{10,99}\b/u],
  ['an Anthropic key', /\bsk-ant-[\w-]{20,}/u],
  ['an OpenAI key', /\bsk-(?:proj|svcacct|admin)-[\w-]{20,}|\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}/u],
  ['a Google API key', /\bAIza[\w-]{35}\b/u],
  ['an npm token', /\bnpm_[A-Za-z0-9]{36}\b/u],
  ['a JSON web token', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/u],
];
const CHAT_POST = /^mcp__chat__(?:send|upload)$/u;
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const ALL_TRACKED = /^-[A-Za-z]*a[A-Za-z]*$|^--all$/u;
// gh's options that name a file whose text it posts: pr and issue's --body-file and -F, release's --notes-file.
const BODY_FILE = new Set(['--body-file', '-F', '--notes-file']);
const REASON = (kind: string, where: string): string =>
  `skippy/hooks/no-secrets.ts refused this call: ${where} carries what looks like ${kind}. A secret never goes in a `
  + "repository, a pull request, an issue or a chat: keep it in the team's vault and, where a pipeline needs it, in the "
  + "repository's pipeline secrets. Take it out and make the call again.";

export interface Source {
  where: string;
  text: string;
}

/** The kind of credential the text carries, or null. */
export const credential = (value: string): string | null => CREDENTIALS.find(([, shape]) => shape.test(value))?.[0] ?? null;

/** The added lines of a diff, one source per file. */
export function addedLines(diff: string, change: string): Source[] {
  const files = new Map<string, string[]>();
  let lines: string[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ ')) {
      const file = line.slice(4).replace(/^b\//u, '');
      lines = files.get(file) ?? [];
      files.set(file, lines);
    } else if (line.startsWith('+')) {
      lines.push(line.slice(1));
    }
  }
  return [...files].map(([file, added]) => ({ where: `the ${change} to ${file}`, text: added.join('\n') }));
}

const diff = (folder: string, ...args: string[]): string =>
  spawnSync('git', ['-C', folder, 'diff', '-U0', '--no-color', '--no-ext-diff', ...args], { encoding: 'utf8' }).stdout;

/** What a git command would commit: its message and the added lines it would record. */
function commitSources(words: Words, at: number, cwd: string): Source[] {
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
  if (rest[subcommand] !== 'commit') return [];
  const options = rest.slice(subcommand + 1);
  const sources = [{ where: 'the commit message', text: options.join(' ') }, ...addedLines(diff(folder, '--cached'), 'staged change')];
  if (options.some((w) => ALL_TRACKED.test(w))) sources.push(...addedLines(diff(folder), 'change'));
  return sources;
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
export function bashSources(command: string, cwd: string): Source[] {
  const sources: Source[] = [];
  let folder = cwd;
  for (const words of expanded(command)) {
    const at = commandIndex(words, new Set(['git', 'gh']));
    const name = path.basename(words[at] ?? '');
    if (name === 'cd') folder = fullPath(words[at + 1] ?? '~', folder);
    else if (name === 'git') sources.push(...commitSources(words, at, folder));
    else if (name === 'gh') sources.push(...ghSources(words, at, folder));
  }
  return sources;
}

/** Every string in a tool's input, however deep. */
export function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  return isObject(value) ? Object.values(value).flatMap(strings) : [];
}

export function sources(data: HookInput): Source[] {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  if (tool === 'Bash') return bashSources(text(input['command']), data.cwd ?? process.cwd());
  if (tool.startsWith('mcp__github__')) return [{ where: 'the GitHub call', text: strings(input).join('\n') }];
  if (CHAT_POST.test(tool)) return [{ where: 'the chat post', text: strings(input).join('\n') }];
  return [];
}

export function decide(data: HookInput): PreToolUseOutput | null {
  if (root(data.cwd ?? process.cwd()) === null) return null;
  for (const source of sources(data)) {
    const kind = credential(source.text);
    if (kind !== null) return output('deny', REASON(kind, source.where));
  }
  return null;
}

if (import.meta.main) runHook(decide);
