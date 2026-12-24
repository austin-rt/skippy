// PreToolUse on Bash: holds a second run of a failed GitHub Actions run until someone looked into the failure (AGENTS.md,
// When a test or a check fails). gh run rerun, and the gh api calls that do the same, name what failed, which of the four
// causes it was and the evidence in RERUN_WHY. Once the same job failed twice, it also names the issue or pull request that
// holds the cause. A run that did not fail starts again freely. A line that hides the command, as in a script, is out of
// its scope. Any exception exits 0 with no decision.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ASSIGNMENT, commandIndex, inFolders, positionals, type Words } from './shell-words.ts';
import { covered, isObject, MAX_OUTPUT, output, runHook, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

export const CAUSES: readonly string[] = ['broken test', 'broken code', 'time limit', 'slowness'];
const WHY = new RegExp(String.raw`^RERUN_WHY=\s*[^\s:].*?:\s*(?:${CAUSES.join('|')})\s*:\s*\S`, 'isu');
// An issue or a pull request, by its address or as repository#number.
const TICKET = /github\.com\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+|[\w.-]+#\d+/u;
const GH = new Set(['gh']);
const RUN_VALUES = new Set(['-R', '--repo', '-j', '--job']);
const API_RERUN = /^\/?repos\/([^/]+\/[^/]+)\/actions\/(runs|jobs)\/([^/]+)\/rerun(?:-failed-jobs)?$/u;
// The repository gh reads from the folder it runs in.
const HERE = '{owner}/{repo}';
// How a run or a job ended when its second run is no answer to a failure.
const NOT_FAILED = new Set(['success', 'skipped', 'neutral']);
const FAILED = new Set(['failure', 'timed_out']);
// GitHub ends a job past its time limit as cancelled, as it does one stopped by hand, and says which only in its annotations.
const CUT_OFF = 'exceeded the maximum execution time';

export interface Rerun {
  repo: string;
  /** The run or the job, as its path under the repository's actions in GitHub's API. */
  target: string;
  why: string;
}

export interface Tried {
  conclusion: string;
  /** How many times the job that failed has failed: the highest count when several did. */
  failures: number;
}

export interface Job {
  name: string;
  attempt: number;
  conclusion: string;
  startedAt: string;
  endedAt: string;
}

export type Lookup = (rerun: Rerun, cwd: string) => Tried;

const optionValue = (args: Words, long: string, short: string): string | undefined => {
  const at = args.findIndex((word) => word === long || word === short);
  return at === -1 ? args.find((word) => word.startsWith(`${long}=`))?.slice(long.length + 1) : args[at + 1];
};

/** The rerun a command asks GitHub for, or null. */
export function rerunOf(words: Words): Rerun | null {
  const at = commandIndex(words, GH);
  if (path.basename(String(words[at])) !== 'gh') return null;
  const args = words.slice(at + 1);
  const why = words.slice(0, at).findLast((word) => ASSIGNMENT.test(word) && word.startsWith('RERUN_WHY=')) ?? '';
  if (args[0] === 'api') {
    const [, repo, kind, id] = args.map((word) => API_RERUN.exec(word)).find((found) => found !== null) ?? [];
    return repo === undefined ? null : { repo, target: `${String(kind)}/${String(id)}`, why };
  }
  if (args.includes('--help') || args.includes('-h')) return null;
  const [group, command, run] = positionals(args, RUN_VALUES);
  if (group !== 'run' || command !== 'rerun') return null;
  const job = optionValue(args, '--job', '-j');
  return { repo: optionValue(args, '--repo', '-R') ?? HERE, target: job === undefined ? `runs/${String(run)}` : `jobs/${job}`, why };
}

/** How many times the named job failed over a run's attempts, or, with no name, the job of its last attempt that failed most. */
export function failuresOf(jobs: readonly Job[], name?: string): number {
  const broke = (job: Job): boolean => FAILED.has(job.conclusion) || job.conclusion === 'cancelled';
  const last = Math.max(...jobs.map((job) => job.attempt));
  const names = name === undefined ? jobs.filter((job) => job.attempt === last && broke(job)).map((job) => job.name) : [name];
  // An attempt lists each job it did not run again as it ended before, with the same start.
  const ran = jobs.filter((job) => !jobs.some((other) => other.attempt < job.attempt && other.name === job.name && other.startedAt === job.startedAt));
  const follows = (job: Job): boolean => ran.some((other) => other.attempt === job.attempt && broke(other) && other.endedAt <= job.startedAt);
  return Math.max(0, ...names.map((each) => {
    const failed = ran.filter((job) => job.name === each && FAILED.has(job.conclusion));
    // A job that failed only ever after another broke is one that waits on it, such as a gate, and fails for it.
    return failed.every(follows) ? 0 : failed.length;
  }));
}

const objects = (listed: unknown): Record<string, unknown>[] => [listed].flat().filter(isObject);

const lookUp: Lookup = ({ repo, target }, cwd) => {
  const read = (under: string, ...flags: string[]): unknown => JSON.parse(execFileSync('gh',
    ['api', `repos/${repo}/${under}`, ...flags],
    { cwd, encoding: 'utf8', maxBuffer: MAX_OUTPUT, timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] }));
  const answer = read(`actions/${target}`);
  if (!isObject(answer)) throw new Error('gh api answered no object');
  const isJob = target.startsWith('jobs/');
  const run = isJob ? `runs/${String(answer['run_id'])}` : target;
  const pages = objects(read(`actions/${run}/jobs?filter=all&per_page=100`, '--paginate', '--slurp'));
  const cutOff = (job: Record<string, unknown>): boolean => job['conclusion'] === 'cancelled'
    && objects(read(`check-runs/${String(job['id'])}/annotations`)).some((note) => text(note['message']).includes(CUT_OFF));
  const jobs = pages.flatMap((page) => objects(page['jobs'])).map((job) => ({
    name: text(job['name']), attempt: Number(job['run_attempt']), conclusion: cutOff(job) ? 'timed_out' : text(job['conclusion']),
    startedAt: text(job['started_at']), endedAt: text(job['completed_at']),
  }));
  return { conclusion: text(answer['conclusion']), failures: failuresOf(jobs, isJob ? text(answer['name']) : undefined) };
};

const RULE = 'AGENTS.md, When a test or a check fails';
const FORM = `RERUN_WHY="<what failed>: <${CAUSES.join(' | ')}>: <the evidence>" gh run rerun ...`;

/** Why a rerun may not start, or null when it may. */
export function held(rerun: Rerun, tried: Tried | null): string | null {
  if (tried !== null && NOT_FAILED.has(tried.conclusion)) return null;
  // Stopped by hand or by a newer push, with no job that failed or ran past its limit.
  if (tried?.conclusion === 'cancelled' && tried.failures === 0) return null;
  const twice = tried !== null && tried.failures > 1;
  if (twice && !(WHY.test(rerun.why) && TICKET.test(rerun.why))) {
    return `it has failed ${String(tried.failures)} times, so running it again proves nothing until its cause is fixed. Fix the cause and `
      + 'push the fix, which starts a new run. When the cause is outside this change, file it with the create-ticket skill, hand it on, and '
      + `name that issue or the pull request that fixes it in the evidence: ${FORM}`;
  }
  if (WHY.test(rerun.why)) return null;
  return 'its failure has to be looked into before it runs again. Read the failed step (gh run view <id> --log-failed), then say what '
    + `failed, which of the four causes it was, and the evidence: ${FORM}. Broken code or a broken test fails the same way again, so fix `
    + 'it instead';
}

export function decide(data: HookInput, look: Lookup = lookUp): PreToolUseOutput | null {
  if (data.tool_name !== 'Bash' || !covered(data, false)) return null;
  for (const [words, cwd] of inFolders(text(data.tool_input?.['command']), data.cwd ?? process.cwd())) {
    const rerun = rerunOf(words);
    if (rerun === null) continue;
    let tried: Tried | null;
    try {
      tried = look(rerun, cwd);
    } catch {
      // A run GitHub does not name, such as a shell variable's, still needs its reason.
      tried = null;
    }
    const why = held(rerun, tried);
    if (why !== null) return output('deny', `skippy/hooks/rerun-gate.ts denied the rerun of ${rerun.repo} ${rerun.target}: ${why} (${RULE}).`);
  }
  return null;
}

if (import.meta.main) runHook(decide);
