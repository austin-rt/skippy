// Holds a pull request into develop, or the branch the settings name (base), until the QA agent passed on its head commit.
//
// SubagentStop, for qa-tester: reads the report's last `tested: <checkout> <sha>` and
// `verdict: <...>` lines and records the verdict for that commit, only when the checkout's HEAD is that commit and git
// shows no change in it, so a record names exactly what was tested. When git cannot read the checkout, its HEAD is another commit or it holds a
// change, the refusal for that commit says which.
// PreToolUse: refuses gh pr create and gh pr ready, the gh api calls that do the same over REST, and the GitHub MCP tools
// that open a pull request or mark one ready,
// unless it passed on the pull request's head commit. Then it runs each of the checks only a person's machine can run that
// the commit's Makefile names (LOCAL_CHECKS) in the checkout at that commit, and refuses with the output of one that fails.
// Only a pull request into develop is held, so a release into main needs neither. Any exception exits 0 with no decision.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commandIndex, fullPath, GIT_VALUE_OPTIONS, inFolders, writtenFiles, type Placed, type Words } from './shell-words.ts';
import { MAX_OUTPUT, isObject, named, output, covered, runHook, settings, text, type HookInput, type PreToolUseOutput } from './lib.ts';

const CREATE_MCP = 'mcp__github__create_pull_request';
// A head branch in another fork is named owner:branch.
const OWNER_PREFIX = /^.*:/u;
const UPDATE_MCP = 'mcp__github__update_pull_request';

export interface Lens {
  agent: string;
  passes: readonly string[];
}

// What each agent's verdict line may say, and which answers pass. qa-tester answers NOTHING TO TEST for a change that
// runs nowhere a person or a caller sees it.
export const LENSES: ReadonlyMap<string, Lens> = new Map([
  ['qa-tester', { agent: 'qa-tester', passes: ['PASS', 'NOTHING TO TEST'] }],
]);
// The Makefile targets a pull request's checks cannot run, so the gate runs them: the flow coverage of the end-to-end tests,
// and the check of the native flows' run on iOS and Android (the writing-tests skill).
export const LOCAL_CHECKS = ['e2e-coverage', 'e2e-native-proof'];
const MAKE_TIMEOUT_MS = 120_000;
const DEFINES_PROBE = '__pr_gate_probe__';
// The end of a failing target's output, where make and the check put the cause.
const OUTPUT_TAIL = 3000;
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

/** Why the commit may not open as a pull request yet, or null when every lens passed on it. */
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
  `skippy/hooks/pr-gate.ts denied \`${quoted}\`: a pull request into ${settings.base} opens only once the QA agent passed on its `
  + `head commit ${sha.slice(0, 12)}, and ${gaps}. Commit everything, then run it on the checkout at that commit: `
  + `Agent(subagent_type: "${named('qa-tester')}", model: "sonnet"), and fix what it finds.` + ' A fix is a new commit, so it runs '
  + 'again on it.');

const unreadHead = (quoted: string): PreToolUseOutput => output('deny',
  `skippy/hooks/pr-gate.ts denied \`${quoted}\`: a pull request into ${settings.base} opens only once the QA agent passed on its `
  + 'head commit, and that commit cannot be read from a branch of the checkout or from GitHub. Push the branch, name it '
  + 'with --head, and run it again.');

/** A gh pr command's options, with the long names standing for the short ones, and the pull request it names. */
export function ghOptions(args: Words, valueOptions: ReadonlySet<string> = VALUE_OPTIONS,
  longNames: ReadonlyMap<string, string> = LONG_NAMES): [Map<string, string>, string | undefined] {
  const found = new Map<string, string>();
  const rest = [...args];
  let target: string | undefined;
  for (let word = rest.shift(); word !== undefined; word = rest.shift()) {
    const eq = word.indexOf('=');
    if (word.startsWith('-') && eq > 0) {
      const name = word.slice(0, eq);
      found.set(longNames.get(name) ?? name, word.slice(eq + 1));
    } else if (valueOptions.has(word)) {
      found.set(longNames.get(word) ?? word, rest.shift() ?? '');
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

/** A pull request a call opens: its base, how to read the head commits it may open with, looked up only when the base is
 * held, and the folder the call runs in. */
interface Opening {
  base: string;
  heads: () => string[];
  cwd: string;
}

export interface MakeRun {
  /** The exit status, or null when make did not exit by itself. */
  status: number | null;
  output: string;
  /** Why make did not run to the end: ETIMEDOUT past MAKE_TIMEOUT_MS, ENOENT when it could not start. */
  error: string | null;
}

/**
 * Reads what the hook cannot see in the call itself. Each throws when it cannot answer. A head commit that cannot be
 * read is refused, and any other lookup that throws gives no decision.
 */
export interface Lookups {
  /** The commit a branch of a checkout points at. */
  localSha: (cwd: string, branch: string) => string;
  /** The commit a branch points at on GitHub, with gh run in cwd so a repo of {owner}/{repo} names the checkout's own. */
  remoteSha: (repo: string, branch: string, cwd?: string) => string;
  /** An existing pull request's base and head commit: gh pr view's target, or a number with its repository. */
  pullRequest: (cwd: string, target: string | undefined, repo: string | undefined) => PullRequest;
  /** A commit's root Makefile, or '' when it has none. Throws when the checkout does not hold the commit. */
  makefile: (cwd: string, sha: string) => string;
  /** Whether a Makefile's text has a rule for a target, as make reads it in a folder, without running the rule. */
  defines: (cwd: string, makefile: string, target: string) => boolean;
  /** Runs one make target in a folder. */
  make: (cwd: string, target: string) => MakeRun;
}

const gh = (cwd: string, args: Words): string =>
  execFileSync('gh', args, { cwd, encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

export const LOOKUPS: Lookups = {
  localSha: (cwd, branch) => git(cwd, ['rev-parse', '--verify', `${branch}^{commit}`]),
  remoteSha: (repo, branch, cwd = process.cwd()) => gh(cwd, ['api', `repos/${repo}/commits/${branch}`, '--jq', '.sha']),
  pullRequest: (cwd, target, repo) => {
    const answer: unknown = JSON.parse(gh(cwd, ['pr', 'view', ...(target === undefined ? [] : [target]),
      ...(repo === undefined ? [] : ['--repo', repo]), '--json', 'baseRefName,headRefOid']));
    if (!isObject(answer)) throw new Error('gh pr view answered no object');
    return { base: text(answer['baseRefName']), sha: text(answer['headRefOid']) };
  },
  makefile: (cwd, sha) => {
    git(cwd, ['cat-file', '-e', `${sha}^{commit}`]);
    try {
      return git(cwd, ['show', `${sha}:Makefile`]);
    } catch {
      return '';
    }
  },
  // A rule line has several spellings (`a :`, `a b:`, a variable), so make reads it rather than a pattern. Its rule
  // database lists each rule without running a recipe, which -n still does for `+` lines and $(MAKE). C keeps the
  // database's notes in English, and the probe goal has no recipe.
  defines: (cwd, makefile, target) => {
    const run = spawnSync('make', ['--no-print-directory', '-p', '-q', '-f', '-', DEFINES_PROBE], {
      cwd, input: `${makefile}\n${DEFINES_PROBE}:\n`, encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: MAKE_TIMEOUT_MS,
      env: { ...process.env, LC_ALL: 'C' },
    });
    // -q answers 0 or 1. Anything else is a Makefile make cannot read or a make that cannot start, so the run of the
    // target refuses with make's own reason.
    if (run.status !== 0 && run.status !== 1) return true;
    const files = run.stdout.slice(run.stdout.indexOf('\n# Files\n'));
    return files.split('\n\n').some((entry) => {
      const lines = entry.split('\n');
      return lines.some((line) => line.startsWith(`${target}:`)) && !lines.includes('# Not a target:');
    });
  },
  make: (cwd, target) => {
    const run = spawnSync('make', ['--no-print-directory', target],
      { cwd, encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: MAKE_TIMEOUT_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    // spawnSync's errors are system errors with a code, and a start failure leaves stdout and stderr null.
    if (run.error !== undefined) return { status: run.status, output: '', error: String(Reflect.get(run.error, 'code')) };
    return { status: run.status, output: `${run.stdout}${run.stderr}`.trim(), error: null };
  },
};

const existing = (pr: PullRequest, cwd: string): Opening => ({ base: pr.base, heads: () => [pr.sha], cwd });

/** The pull request one gh pr create or gh pr ready opens, or null for any other command. */
function ghPullRequest(words: Words, cwd: string, lookups: Lookups, earlier: Words[]): Opening | null {
  const at = words.findIndex((w) => path.basename(w) === 'gh');
  const action = words[at + 2];
  if (at < 0 || words[at + 1] !== 'pr' || (action !== 'create' && action !== 'ready')) return null;
  const [opts, target] = ghOptions(words.slice(at + 3));
  if (action === 'ready') return words.includes('--undo') ? null : existing(lookups.pullRequest(cwd, target, opts.get('--repo')), cwd);
  // A gh pr create with no base goes to the default branch, main.
  return { base: opts.get('--base') ?? 'main', heads: () => createdHeads(cwd, opts, lookups, earlier), cwd };
}

// gh api options that take a value, and those that add a field to the request's body.
const API_VALUE_OPTIONS = new Set(['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input', '-q',
  '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview']);
const API_FIELD_OPTIONS = new Set(['-f', '--raw-field', '-F', '--field']);
// repos/<owner>/<repo>/pulls[/<number>[/ccr/ready_for_review]]. The ccr route, which marks a draft ready, is one only a cloud
// session's GitHub proxy serves, since GitHub's own REST API cannot.
const API_PULLS = /^\/?repos\/([^/]+\/[^/]+)\/pulls(?:\/(\d+)(\/ccr\/ready_for_review)?)?\/?$/u;
// gh api fills these in from the checkout it runs in, as gh pr does with no --repo.
const CHECKOUT_REPO = '{owner}/{repo}';

interface ApiCall {
  method: string;
  endpoint: string;
  fields: Map<string, string>;
}

/** A gh api call's method, endpoint and body fields: its -f and -F fields, or the JSON object --input names. */
function apiCall(args: Words, cwd: string, earlier: Placed[]): ApiCall {
  const fields = new Map<string, string>();
  let method: string | undefined;
  let endpoint = '';
  let input: string | undefined;
  let pending: string | undefined;
  for (const arg of args) {
    let word = arg;
    let value: string;
    const eq = word.indexOf('=');
    if (pending !== undefined) {
      word = pending;
      value = arg;
      pending = undefined;
    } else if (word.startsWith('--') && eq > 0) {
      value = word.slice(eq + 1);
      word = word.slice(0, eq);
    } else if (API_VALUE_OPTIONS.has(word)) {
      pending = word;
      continue;
    } else if (/^-[A-Za-z]./u.test(word) && API_VALUE_OPTIONS.has(word.slice(0, 2))) {
      value = word.slice(2);
      word = word.slice(0, 2);
    } else {
      if (!word.startsWith('-') && endpoint === '') endpoint = word;
      continue;
    }
    if (word === '-X' || word === '--method') method = value.toUpperCase();
    else if (word === '--input') input = value;
    else if (API_FIELD_OPTIONS.has(word) && value.includes('=')) fields.set(value.slice(0, value.indexOf('=')), value.slice(value.indexOf('=') + 1));
  }
  if (input !== undefined) {
    // A body from standard input, from a file the line writes first, or from one that cannot be read as JSON is not seen
    // here, so its base and head stay unknown and the call is held.
    const file = fullPath(input, cwd);
    const written = earlier.some(([command, where]) => writtenFiles(command).some((name) => fullPath(name, where) === file));
    let body: unknown = {};
    if (input !== '-' && !written) {
      try {
        body = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        // Held below as a body whose base cannot be read.
      }
    }
    if (isObject(body)) for (const [key, value] of Object.entries(body)) fields.set(key, String(value));
  }
  // gh api sends GET unless the call names a method or carries a body.
  return { method: method ?? (fields.size > 0 || input !== undefined ? 'POST' : 'GET'), endpoint, fields };
}

/** The pull request one gh api call opens or marks ready, as gh pr create and gh pr ready do, or null for any other call. */
function ghApiPullRequest(words: Words, cwd: string, lookups: Lookups, earlier: Placed[]): Opening | null {
  const at = words.findIndex((w) => path.basename(w) === 'gh');
  if (at < 0 || words[at + 1] !== 'api') return null;
  const { method, endpoint, fields } = apiCall(words.slice(at + 2), cwd, earlier);
  const [, named = '', number, ready] = API_PULLS.exec(endpoint) ?? [];
  if (named === '') return null;
  const repo = named === CHECKOUT_REPO ? undefined : named;
  if (number === undefined) {
    if (method !== 'POST') return null;
    const opts = new Map<string, string>([['--head', fields.get('head') ?? '']]);
    if (repo !== undefined) opts.set('--repo', repo);
    // A body whose base cannot be read is held as one into the held branch.
    return { base: fields.get('base') ?? settings.base, heads: () => createdHeads(cwd, opts, lookups, earlier.map(([command]) => command)), cwd };
  }
  return ready !== undefined && method === 'POST' ? existing(lookups.pullRequest(cwd, number, repo), cwd) : null;
}

/** The commits a gh pr create may open with: the checkout's branch of that name and GitHub's, where each has it. After a
 * git push of that branch earlier in the same line, only the checkout's, since that push sends it to GitHub before gh
 * reads it there. */
function createdHeads(cwd: string, opts: ReadonlyMap<string, string>, lookups: Lookups, earlier: Words[]): string[] {
  const branch = (opts.get('--head') ?? git(cwd, ['branch', '--show-current'])).replace(OWNER_PREFIX, '');
  // A lookup that throws means that side has no such branch.
  const read = (lookup: () => string): string[] => {
    try {
      return [lookup()];
    } catch {
      return [];
    }
  };
  const local = read(() => lookups.localSha(cwd, branch));
  if (local.length > 0 && earlier.length > 0) {
    const current = git(cwd, ['branch', '--show-current']);
    if (earlier.some((words) => pushes(words, branch, current))) return local;
  }
  return [...new Set([...local, ...read(() => lookups.remoteSha(opts.get('--repo') ?? '{owner}/{repo}', branch, cwd))])];
}

const DRY_RUN = new Set(['--dry-run', '-n']);
const CHECKED_OUT = new Set(['HEAD', '@']);

/** Whether a command is a git push that sends the branch to GitHub: one that names it, or names the branch checked out
 * or no branch while that is the branch, and is no dry run. */
function pushes(all: Words, branch: string, current: string): boolean {
  const words = all.slice(commandIndex(all, new Set(['git'])));
  let j = 1;
  for (let word = words[j]; word?.startsWith('-') === true; word = words[j]) j += GIT_VALUE_OPTIONS.has(word) ? 2 : 1;
  if (path.basename(words[0] ?? '') !== 'git' || words[j] !== 'push') return false;
  const args = words.slice(j + 1);
  if (args.some((arg) => DRY_RUN.has(arg))) return false;
  const named = (name: string): string => (CHECKED_OUT.has(name) ? current : name.replace(/^refs\/heads\//u, ''));
  // The words after the remote are refspecs, [+]<src>[:<dst>], which send <src> to GitHub's <dst>, or to <src> with no <dst>.
  const sendsBranch = (spec: string): boolean => {
    const plain = spec.replace(/^\+/u, '');
    const colon = plain.indexOf(':');
    return named(colon < 0 ? plain : plain.slice(0, colon)) === branch && named(plain.slice(colon + 1)) === branch;
  };
  const refspecs = args.filter((arg) => !arg.startsWith('-')).slice(1);
  return refspecs.length === 0 ? current === branch : refspecs.some(sendsBranch);
}

function mcpPullRequest(tool: string, input: Record<string, unknown>, lookups: Lookups, cwd: string): Opening | null {
  const repo = `${text(input['owner'])}/${text(input['repo'])}`;
  if (tool === CREATE_MCP) {
    return { base: text(input['base']), heads: () => [lookups.remoteSha(repo, text(input['head']).replace(OWNER_PREFIX, ''))], cwd };
  }
  if (tool === UPDATE_MCP && input['draft'] === false) return existing(lookups.pullRequest(process.cwd(), String(input['pullNumber']), repo), cwd);
  return null;
}

/** Why a commit fails a check of LOCAL_CHECKS its Makefile names, run in the checkout at that commit, or null. */
export function localProblem(cwd: string, sha: string, lookups: Lookups): string | null {
  let makefile: string;
  try {
    makefile = lookups.makefile(cwd, sha);
  } catch {
    return `${cwd} does not hold it, so the checks its Makefile may name cannot run. Run the call from a checkout of the `
      + "pull request's repository at that commit";
  }
  const root = git(cwd, ['rev-parse', '--show-toplevel']);
  const targets = LOCAL_CHECKS.filter((target) => lookups.defines(root, makefile, target));
  if (targets.length === 0) return null;
  const unclean = unrecordable(cwd, sha);
  if (unclean !== null) return `make ${targets.join(' and make ')} run in the checkout at that commit, and ${unclean.why}`;
  for (const target of targets) {
    const run = lookups.make(root, target);
    // A target can exit 0 and still time out, while a process it started holds its output open.
    if (run.error === 'ETIMEDOUT') return `make ${target} did not finish in ${String(MAKE_TIMEOUT_MS / 1000)} seconds`;
    if (run.error !== null) return `make ${target} could not run (${run.error})`;
    if (run.status !== 0) return `make ${target} failed:\n${run.output.slice(-OUTPUT_TAIL)}`;
  }
  return null;
}

const localRefusal = (quoted: string, sha: string, problem: string): PreToolUseOutput => output('deny',
  `skippy/hooks/pr-gate.ts denied \`${quoted}\`: a pull request into ${settings.base} opens only once the checks its repository `
  + `runs on a person's machine pass on its head commit ${sha.slice(0, 12)}, and ${problem}\nFix what it names and make the `
  + 'call again. A change to the code goes in a new commit, which the QA agent then tests again.');

const openedBy = (words: Words, cwd: string, lookups: Lookups, earlier: Placed[]): Opening | null =>
  ghPullRequest(words, cwd, lookups, earlier.map(([command]) => command)) ?? ghApiPullRequest(words, cwd, lookups, earlier);

export function gate(data: HookInput, dir: string, lookups: Lookups = LOOKUPS): PreToolUseOutput | null {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  const line = tool === 'Bash' ? inFolders(text(input['command']), data.cwd ?? process.cwd()) : [];
  const opened: [string, Opening | null][] = tool === 'Bash'
    ? line.map(([words, cwd], i) => [words.join(' '), openedBy(words, cwd, lookups, line.slice(0, i))])
    : [[`${tool} ${text(input['owner'])}/${text(input['repo'])}`, mcpPullRequest(tool, input, lookups, data.cwd ?? process.cwd())]];
  for (const [quoted, pr] of opened) {
    if (pr?.base !== settings.base) continue;
    let shas: string[];
    try {
      shas = pr.heads();
    } catch {
      return unreadHead(quoted);
    }
    if (shas.length === 0) return unreadHead(quoted);
    for (const sha of shas) {
      const gaps = missing(sha, dir);
      if (gaps !== null) return refusal(quoted, sha, gaps);
    }
    for (const sha of shas) {
      const problem = localProblem(pr.cwd, sha, lookups);
      if (problem !== null) return localRefusal(quoted, sha, problem);
    }
  }
  return null;
}

export function decide(data: StopInput): PreToolUseOutput | null {
  // Codex, which marks its input with turn_id, has no SubagentStop to record a verdict (plugin/README.md, Hooks).
  if ('turn_id' in data || data.cwd === undefined || !covered(data, false)) return null;
  if (data.hook_event_name === 'SubagentStop') {
    record(data, recordsDir());
    return null;
  }
  return gate(data, recordsDir());
}

if (import.meta.main) runHook(decide, 'pr-gate');
