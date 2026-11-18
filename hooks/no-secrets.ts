// Refuses a commit, GitHub text or chat post that carries a credential: secrets live in the team's vault.
//
// PreToolUse: reads what a call sends out (outgoing.ts): a git commit's message and message file and every change it
// could record (the tracked changes since HEAD and the untracked files), gh text, every text field of a GitHub MCP tool,
// and a chat post or upload. It refuses on the first credential shape it finds and names the kind and where, never the
// value, and refuses a commit whose changes git could not print in full. Any exception exits 0 with no decision.
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { outgoing, type Source } from './outgoing.ts';
import { MAX_OUTPUT, output, root, runHook, type HookInput, type PreToolUseOutput } from './workspace.ts';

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
const REASON = (kind: string, where: string): string =>
  `skippy/hooks/no-secrets.ts refused this call: ${where} carries what looks like ${kind}. A secret never goes in a `
  + "repository, a pull request, an issue or a chat: keep it in the team's vault and, where a pipeline needs it, in the "
  + "repository's pipeline secrets. Take it out and make the call again.";
const UNREAD = 'skippy/hooks/no-secrets.ts refused this call: a change or an untracked file in the repository was too '
  + 'large to read in full, so the commit could not be checked for a secret. Commit the change in smaller parts, and '
  + 'ignore or move a large untracked file such as a dataset or a video.';

/** The kind of credential the text carries, or null. */
export const credential = (value: string): string | null => CREDENTIALS.find(([, shape]) => shape.test(value))?.[0] ?? null;

/** The added lines of a diff, one source per file. A file's name is the +++ line of its header, which runs from its
 * diff --git line, so an added line whose own text starts with ++ stays a line. */
export function addedLines(diff: string, change: string): Source[] {
  const files = new Map<string, string[]>();
  let lines: string[] = [];
  let header = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      header = true;
    } else if (header && line.startsWith('+++ ')) {
      header = false;
      lines = [];
      files.set(line.slice(4).replace(/^b\//u, ''), lines);
    } else if (!header && line.startsWith('+')) {
      lines.push(line.slice(1));
    }
  }
  return [...files].map(([file, added]) => ({ where: `the ${change} to ${file}`, text: added.join('\n') }));
}

const readable = (file: string): boolean => {
  try {
    fs.accessSync(file, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

/** Everything a commit in the folder could record: the tracked changes since HEAD (the index alone before a first
 * commit) and the untracked files, since a git add earlier in the line, a path named after commit or -a stages them.
 * Null when git's answer ran past maxOutput, so the change cannot be read in full. */
export function changes(folder: string, maxOutput = MAX_OUTPUT): Source[] | null {
  const git = (...args: string[]): SpawnSyncReturns<string> =>
    spawnSync('git', ['-C', folder, ...args], { encoding: 'utf8', maxBuffer: maxOutput });
  const diffArgs = ['diff', '-U0', '--no-color', '--no-ext-diff'];
  const sinceHead = git(...diffArgs, 'HEAD');
  if (sinceHead.error !== undefined) return null;
  // git diff HEAD fails only where there is no commit yet, and then the index holds the whole commit.
  const diff = sinceHead.status === 0 ? sinceHead : git(...diffArgs, '--cached');
  const untracked = git('ls-files', '-z', '--others', '--exclude-standard');
  if (diff.error !== undefined || untracked.error !== undefined) return null;
  // A nested repository or a dangling link is listed too, and neither reads as a file. A file nobody may read cannot be
  // committed either, so it is skipped rather than ending the check.
  const files = untracked.stdout.split('\0').map((file) => path.join(folder, file))
    .filter((file) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() && readable(file));
  // A file past the limit is refused like an over-limit diff, since reading it whole could throw and end the check.
  if (files.some((file) => fs.statSync(file).size > maxOutput)) return null;
  const sources = files.map((file) => ({ where: `the untracked file ${path.relative(folder, file)}`, text: fs.readFileSync(file, 'utf8') }));
  return [...addedLines(diff.stdout, 'change'), ...sources];
}

/** What a call sends out: each text it posts, then each commit's message and changes. Null when a commit's changes
 * could not be read in full. */
export function sources(data: HookInput, maxOutput = MAX_OUTPUT): Source[] | null {
  const { commits, texts } = outgoing(data);
  const sent = [...texts];
  for (const commit of commits) {
    const changed = changes(commit.folder, maxOutput);
    if (changed === null) return null;
    sent.push({ where: 'the commit message', text: commit.message }, ...changed);
  }
  return sent;
}

export function decide(data: HookInput, maxOutput = MAX_OUTPUT): PreToolUseOutput | null {
  if (root(data.cwd ?? process.cwd()) === null) return null;
  const sent = sources(data, maxOutput);
  if (sent === null) return output('deny', UNREAD);
  for (const source of sent) {
    const kind = credential(source.text);
    if (kind !== null) return output('deny', REASON(kind, source.where));
  }
  return null;
}

if (import.meta.main) runHook(decide);
