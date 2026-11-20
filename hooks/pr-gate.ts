// Holds a pull request into develop until the QA and coverage agents passed on its head commit (AGENTS.md, How changes
// get in).
//
// SubagentStop, for skippy:qa-tester and skippy:coverage-analyst: reads the report's last `tested: <checkout> <sha>` and
// `verdict: <...>` lines and records the verdict for that commit, only when the checkout's HEAD is that commit and git
// shows no change in it, so a record names exactly what was tested. When git cannot read the checkout, its HEAD is another commit or it holds a
// change, the refusal for that commit says which.
// PreToolUse: refuses gh pr create and gh pr ready, and the GitHub MCP tools that open a pull request or mark one ready,
// unless both passed on the pull request's head commit. Only a pull request into develop is held, so a release into main
// needs neither. Outside an acme workspace it gives no decision. Any exception exits 0 with no decision.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { inFolders, type Words } from './shell-words.ts';
import { MAX_OUTPUT, isObject, output, root, runHook, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

export const HELD_BASE = 'develop';
const CREATE_MCP = 'mcp__github__create_pull_request';
// A head branch in another fork is named owner:branch.
const OWNER_PREFIX = /^.*:/u;
const UPDATE_MCP = 'mcp__github__update_pull_request';

export interface Lens {
  agent: string;
  passes: readonly string[];
}

// What each agent's verdict line may say, and which answers pass. Each answers NOTHING TO TEST for a change it has
// nothing to check in: qa-tester when it runs nowhere a person or a caller sees it, coverage-analyst when it holds no
// owned code.
export const LENSES: ReadonlyMap<string, Lens> = new Map([
  ['skippy:coverage-analyst', { agent: 'coverage-analyst', passes: ['PASS', 'NOTHING TO TEST'] }],
  ['qa-tester', { agent: 'qa-tester', passes: ['PASS', 'NOTHING TO TEST'] }],
]);
// An agent may print the two lines as its report lays them out: numbered, as bullets, or in backticks.
const TESTED = /^(?:[-*]|\d+[.)])?\s*`?tested: (\/\S+) ([0-9a-f]{40})`?\s*$/gmu;
const VERDICT = /^(?:[-*]|\d+[.)])?\s*`?verdict: (PASS|FAIL|BLOCKED|NOTHING TO TEST)\b/gmu;
// gh pr create and gh pr ready options that take a value.
const VALUE_OPTIONS = new Set(['-B', '--base', '-H', '--head', '-b', '--body', '-F', '--body-file', '-R', '--repo', '-t',
  '--title', '-T', '--template', '-a', '--assignee', '-l', '--label', '-m', '--milestone', '-p', '--project', '-r',
  '--reviewer', '--recover']);
// The plugin an agent's name is prefixed with, as in skippy:qa-tester.
const PLUGIN_NAME = /^[\w-]+:/u;
const LONG_NAMES = new Map([['-B', '--base'], ['-H', '--head'], ['-R', '--repo']]);

/** Where the hook keeps one file per commit and agent, holding the verdict. */
export const recordsDir = (): string => process.env['SKIPPY_PR_GATE_DIR'] ?? settings.records;

const recordPath = (dir: string, sha: string, agent: string): string => path.join(dir, `${sha}.${agent}`);
// SubagentStop's stderr reaches no one when the hook exits 0 (code.claude.com/docs/en/hooks), so the refusal carries it.
const skipPath = (dir: string, sha: string, agent: string): string => path.join(dir, `${sha}.${agent}.not-recorded`);

/** Why the agent's last report on a commit was not recorded, worded to follow "has no verdict for it", or nothing. */
function lastSkip(dir: string, sha: string, agent: string): string {
  try {
    return `; its last report was not recorded because ${fs.readFileSync(skipPath(dir, sha, agent), 'utf8').trim()}`;
  } catch {
    return '';
  }
}

const git = (cwd: string, args: Words): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: MAX_OUTPUT, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

const lastMatch = (report: string, pattern: RegExp): RegExpExecArray | undefined => [...report.matchAll(pattern)].at(-1);

export interface StopInput extends HookInput {
  agent_type?: string;
  last_assistant_message?: string;
}

/** Why a report could not be recorded, and the commits whose refusal should say so: the reported one, and the checkout's
 * HEAD when it differs. */
interface Unrecorded {
  why: string;
  shas: string[];
}

/** Why a verdict for this checkout and commit cannot stand, or null when the checkout is clean at that commit. A checkout
 * anywhere counts, a worktree among them, since the verdict is kept by commit. */
function unrecordable(checkout: string, sha: string): Unrecorded | null {
  let head: string;
  let changes: string;
  try {
    head = git(checkout, ['rev-parse', 'HEAD']);
    changes = git(checkout, ['status', '--porcelain']);
  } catch {
    return { why: `git cannot read ${checkout} as a checkout`, shas: [sha] };
  }
  if (head !== sha) return { why: `${checkout} is at ${head.slice(0, 12)}, not the reported ${sha.slice(0, 12)}`, shas: [sha, head] };
  if (changes !== '') return { why: `${checkout} has uncommitted changes, which the commit does not hold`, shas: [sha] };
  return null;
}

/** Records the verdict a finished agent reports for its commit, and answers the file written, or null. */
export function record(data: StopInput, dir: string): string | null {
  const lens = LENSES.get((data.agent_type ?? '').replace(PLUGIN_NAME, ''));
  const report = text(data.last_assistant_message);
  const tested = lastMatch(report, TESTED);
  const verdict = lastMatch(report, VERDICT)?.[1];
  if (lens === undefined || tested === undefined || verdict === undefined) return null;
  const [, checkout = '', sha = ''] = tested;
  const unrecorded = unrecordable(checkout, sha);
  fs.mkdirSync(dir, { recursive: true });
  if (unrecorded !== null) {
    for (const commit of unrecorded.shas) fs.writeFileSync(skipPath(dir, commit, lens.agent), `${unrecorded.why}\n`);
    return null;
  }
  const file = recordPath(dir, sha, lens.agent);
  fs.writeFileSync(file, `${verdict}\n`);
  return file;
}

/** Why the commit may not open as a pull request yet, or null when both agents passed on it. */
export function missing(sha: string, dir: string): string | null {
  const gaps = [...LENSES.values()].flatMap(({ agent, passes }) => {
    const file = recordPath(dir, sha, agent);
    const verdict = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
    if (verdict === null) return [`${agent} has no verdict for it${lastSkip(dir, sha, agent)}`];
    return passes.includes(verdict) ? [] : [`${agent} answered ${verdict}`];
  });
  return gaps.length === 0 ? null : gaps.join(', and ');
}

const refusal = (quoted: string, sha: string, gaps: string): PreToolUseOutput => output('deny',
  `skippy/hooks/pr-gate.ts denied \`${quoted}\`: a pull request into develop opens only once the coverage and QA agents `
  + `passed on its head commit ${sha.slice(0, 12)}, and ${gaps}. Commit everything, then run each on the checkout at `
  + 'that commit: Agent(subagent_type: "skippy:coverage-analyst", model: "sonnet") and Agent(subagent_type: '
  + '"skippy:qa-tester", model: "sonnet"), and fix what they find. A fix is a new commit, so both run again on it.');

/** A gh pr command's options, with the long names standing for the short ones, and the pull request it names. */
export function ghOptions(args: Words): [Map<string, string>, string | undefined] {
  const found = new Map<string, string>();
  const rest = [...args];
  let target: string | undefined;
  for (let word = rest.shift(); word !== undefined; word = rest.shift()) {
    const eq = word.indexOf('=');
    if (word.startsWith('-') && eq > 0) {
      const name = word.slice(0, eq);
      found.set(LONG_NAMES.get(name) ?? name, word.slice(eq + 1));
    } else if (VALUE_OPTIONS.has(word)) {
      found.set(LONG_NAMES.get(word) ?? word, rest.shift() ?? '');
    } else if (!word.startsWith('-')) {
      target ??= word;
    }
  }
  return [found, target];
}

export interface PullRequest {
  base: string;
  sha: string;
}

/** A pull request a call opens: its base, and how to read its head commit, looked up only when the base is held. */
interface Opening {
  base: string;
  head: () => string;
}

/** Reads what the hook cannot see in the call itself. Each throws when it cannot answer, and the hook then gives no decision. */
export interface Lookups {
  /** The commit a branch of a checkout points at. */
  localSha: (cwd: string, branch: string) => string;
  /** The commit a branch points at on GitHub. */
  remoteSha: (repo: string, branch: string) => string;
  /** An existing pull request's base and head commit: gh pr view's target, or a number with its repository. */
  pullRequest: (cwd: string, target: string | undefined, repo: string | undefined) => PullRequest;
}

const gh = (cwd: string, args: Words): string =>
  execFileSync('gh', args, { cwd, encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export const LOOKUPS: Lookups = {
  localSha: (cwd, branch) => git(cwd, ['rev-parse', '--verify', `${branch}^{commit}`]),
  remoteSha: (repo, branch) => gh(process.cwd(), ['api', `repos/${repo}/commits/${branch}`, '--jq', '.sha']),
  pullRequest: (cwd, target, repo) => {
    const answer: unknown = JSON.parse(gh(cwd, ['pr', 'view', ...(target === undefined ? [] : [target]),
      ...(repo === undefined ? [] : ['--repo', repo]), '--json', 'baseRefName,headRefOid']));
    if (!isObject(answer)) throw new Error('gh pr view answered no object');
    return { base: text(answer['baseRefName']), sha: text(answer['headRefOid']) };
  },
};

const existing = (pr: PullRequest): Opening => ({ base: pr.base, head: () => pr.sha });

/** The pull request one gh pr create or gh pr ready opens, or null for any other command. */
function ghPullRequest(words: Words, cwd: string, lookups: Lookups): Opening | null {
  const at = words.findIndex((w) => path.basename(w) === 'gh');
  const action = words[at + 2];
  if (at < 0 || words[at + 1] !== 'pr' || (action !== 'create' && action !== 'ready')) return null;
  const [opts, target] = ghOptions(words.slice(at + 3));
  if (action === 'ready') return words.includes('--undo') ? null : existing(lookups.pullRequest(cwd, target, opts.get('--repo')));
  // A gh pr create with no base goes to the default branch, main.
  return { base: opts.get('--base') ?? 'main', head: () => lookups.localSha(cwd, (opts.get('--head') ?? git(cwd, ['branch', '--show-current'])).replace(OWNER_PREFIX, '')) };
}

function mcpPullRequest(tool: string, input: Record<string, unknown>, lookups: Lookups): Opening | null {
  const repo = `${text(input['owner'])}/${text(input['repo'])}`;
  if (tool === CREATE_MCP) {
    return { base: text(input['base']), head: () => lookups.remoteSha(repo, text(input['head']).replace(OWNER_PREFIX, '')) };
  }
  if (tool === UPDATE_MCP && input['draft'] === false) return existing(lookups.pullRequest(process.cwd(), String(input['pullNumber']), repo));
  return null;
}

export function gate(data: HookInput, dir: string, lookups: Lookups = LOOKUPS): PreToolUseOutput | null {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  const opened: [string, Opening | null][] = tool === 'Bash'
    ? inFolders(text(input['command']), data.cwd ?? process.cwd()).map(([words, cwd]) => [words.join(' '), ghPullRequest(words, cwd, lookups)])
    : [[`${tool} ${text(input['owner'])}/${text(input['repo'])}`, mcpPullRequest(tool, input, lookups)]];
  for (const [quoted, pr] of opened) {
    if (pr?.base !== HELD_BASE) continue;
    const sha = pr.head();
    const gaps = missing(sha, dir);
    if (gaps !== null) return refusal(quoted, sha, gaps);
  }
  return null;
}

export function decide(data: StopInput): PreToolUseOutput | null {
  // Codex, which marks its input with turn_id, has no SubagentStop to record a verdict (plugin/README.md, Hooks).
  if ('turn_id' in data || data.cwd === undefined || root(data.cwd) === null) return null;
  if (data.hook_event_name === 'SubagentStop') {
    record(data, recordsDir());
    return null;
  }
  return gate(data, recordsDir());
}

if (import.meta.main) runHook(decide);
