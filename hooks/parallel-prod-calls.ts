// PreToolUse on Bash: refuses calls to a prod or vendor service made in parallel. A prod service limits what all its
// callers take together, not what one agent takes, and Stripe, OpenAI and Anthropic limit the account prod shares, so
// parallel reads can stop a service or use up prod's rate limit. It refuses a line that names a prod or vendor service and
// runs something other than a local tool several at a time: through xargs -P with more than one process, GNU parallel
// with more than one job, curl --parallel, or a command sent to the background with & that names the service itself. A
// local tool is one in LOCAL, alone or as every command of a shell string, so a search run in parallel that only names a
// host runs. It is not a sandbox: a script that hides the host or the runner is out of its scope. Any exception exits 0 with no decision.
import path from 'node:path';
import { blankQuotes, commandIndex, commands, expanded, splitHeredocs, type Words } from './shell-words.ts';
import { output, callRoot, runHook, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

// The vendor APIs whose account prod shares, and the prod hosts, boxes and scripts the settings name.
const VENDORS = String.raw`api\.(?:stripe|openai|anthropic)\.com`;
const prod = (): RegExp => new RegExp([...settings.prod, VENDORS].join('|'), 'u');
// The Stripe CLI calls Stripe's API, so it names the service when it runs, not when another command names it.
const STRIPE = new Set(['stripe']);
// Tools that only work on local files and text.
const LOCAL = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'wc', 'cat', 'head', 'tail', 'cut', 'sort', 'uniq', 'tr',
  'jq', 'yq', 'sed', 'awk', 'ls', 'stat', 'file', 'du', 'echo', 'printf', 'basename', 'dirname', 'realpath', 'readlink',
  'shasum', 'md5', 'md5sum', 'sha256sum', 'git', 'diff', 'cmp', 'test', 'true']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash']);
const LOCAL_OR_SHELL = new Set([...LOCAL, ...SHELLS]);
const SHELL_STRING_FLAG = /^-[a-zA-Z]*c[a-zA-Z]*$/u;
const LAUNCHERS = new Set(['xargs', 'parallel']);
const CURL = new Set(['curl']);
// xargs's short options that take a value, GNU's and BSD's, attached or as the next word.
const XARGS_VALUE_LETTER = /[adEIJLnPRSs]/u;
// GNU xargs's long options that take the next word as their value when no = joins one.
const XARGS_LONG_VALUE = new Set(['--arg-file', '--delimiter', '--max-args', '--max-procs', '--max-chars', '--process-slot-var']);
// GNU parallel's job count, which defaults to one job per CPU.
const PARALLEL_JOBS = new Set(['-j', '--jobs', '-P', '--max-procs']);
const PARALLEL_JOBS_JOINED = /^(?:-[jP]|--(?:jobs|max-procs)=)(.*)$/u;
const CURL_PARALLEL = /^(?:--parallel|-[sSfLkvi]*Z[sSfLkvi]*)$/u;
// An & that sends a command to the background, not part of &&, >&, &>, |& or an escaped \&.
const BACKGROUND = /(?<![&>|<\\])&(?![&>])/gu;
// Where a command starts: after a ;, a newline, a pipe, a ( or {, or an & that is no redirect.
const SEPARATOR = /[;\n|({]|(?<![<>\\])&(?!>)/gu;
// 2>&1 and &>, which the word splitter would cut into commands of their own.
const REDIRECTS = /\d*>&\d+|&>/gu;
// How a line runs calls at once, as the reason names it.
export const HOW: Readonly<Record<'xargs' | 'parallel' | 'curl' | 'background', string>> = {
  xargs: 'through xargs -P',
  parallel: 'through parallel',
  curl: 'through curl --parallel',
  background: 'from a command sent to the background with &',
};
const REASON = (call: string, how: string): string =>
  `skippy/hooks/parallel-prod-calls.ts denied \`${call}\`: it calls a prod or vendor service ${how}. No prod service limits `
  + 'what one agent takes, and a vendor limits the account prod shares, so parallel calls can stop a prod service or use '
  + 'up its rate limit. Make the calls one at a time, in the smallest piece that answers the question: a filter, a count, '
  + 'one record by id, or the log that already holds the answer (AGENTS.md, Project context). If this call reaches no prod '
  + 'or vendor service, fix the match in hooks/parallel-prod-calls.ts in austin-rt/skippy.';

const name = (word: string | undefined): string => path.basename(word ?? '');

/** Whether text names a prod or vendor service: a host or script in PROD, or the Stripe CLI as a command. */
function namesProd(line: string): boolean {
  return PROD.test(line) || [...commands(line), ...expanded(line)].some((w) => name(w[commandIndex(w, STRIPE)]) === 'stripe');
}

/** Whether a command only works on local files: a tool in LOCAL, alone or as every command of a shell string. No
 * command at all is xargs's default, echo. */
function local(words: Words): boolean {
  if (words.length === 0) return true;
  const called = name(words[commandIndex(words, LOCAL_OR_SHELL)]);
  if (LOCAL.has(called)) return true;
  const flag = words.findIndex((w) => SHELL_STRING_FLAG.test(w));
  return SHELLS.has(called) && flag !== -1 && commands(String(words[flag + 1])).every(local);
}

/** The number of processes xargs runs at once, '1' when its options name none, and the command it runs. */
function xargsRun(args: Words): [procs: string, command: Words] {
  let procs = '1';
  const rest = [...args];
  for (let word = rest[0]; word?.startsWith('-'); word = rest[0]) {
    rest.shift();
    if (word.startsWith('--')) {
      const [option = '', joined] = word.split(/=(.*)/su);
      const value = joined ?? (XARGS_LONG_VALUE.has(option) ? rest.shift() : undefined);
      if (option === '--max-procs') procs = String(value);
      continue;
    }
    // A cluster with no letter that takes a value gives at 0, whose letter is the dash and whose value is ignored.
    const at = word.slice(1).search(XARGS_VALUE_LETTER) + 1;
    const value = word.slice(at + 1) || rest.shift();
    if (word.charAt(at) === 'P') procs = String(value);
  }
  return [procs, rest];
}

/** The job count GNU parallel's words set: '' when they set none, which means one job per CPU. */
function parallelJobs(args: Words): string {
  let jobs = '';
  args.forEach((word, i) => {
    if (PARALLEL_JOBS.has(word)) jobs = String(args[i + 1]);
    else jobs = PARALLEL_JOBS_JOINED.exec(word)?.[1] ?? jobs;
  });
  return jobs;
}

/** Whether GNU parallel runs a local tool: its words with its options and job count left out, read again as a command,
 * since its command is often one quoted word. */
function parallelRunsLocal(args: Words): boolean {
  const run = args.filter((w, i) => !w.startsWith('-') && !PARALLEL_JOBS.has(args[i - 1] ?? ''));
  return commands(run.join(' ')).every(local);
}

/** How one command runs several calls at a time, or null when it runs one or only local tools. */
function parallelIn(words: Words): string | null {
  let at = commandIndex(words, LAUNCHERS);
  // xargs is a runner, so commandIndex looks past it for another launcher.
  if (!LAUNCHERS.has(name(words[at]))) at = words.findIndex((w) => name(w) === 'xargs');
  const launcher = name(words[at]);
  const args = words.slice(at + 1);
  if (launcher === 'xargs') {
    const [procs, command] = xargsRun(args);
    if (Number(procs) !== 1 && !local(command)) return HOW.xargs;
  }
  if (launcher === 'parallel' && Number(parallelJobs(args)) !== 1 && !parallelRunsLocal(args)) return HOW.parallel;
  const curl = commandIndex(words, CURL);
  if (name(words[curl]) === 'curl' && words.slice(curl + 1).some((w) => CURL_PARALLEL.test(w))) return HOW.curl;
  return null;
}

/** The text of each command sent to the background with &, from where it starts to the &. */
function backgrounded(line: string): string[] {
  const [head] = splitHeredocs(line);
  const [blanked] = blankQuotes(head, true);
  const starts = [...blanked.matchAll(SEPARATOR)].map((m) => m.index + 1);
  return [...blanked.matchAll(BACKGROUND)].map((m) => head.slice(Math.max(0, ...starts.filter((s) => s <= m.index)), m.index));
}

/** Why this shell command is denied, or null. */
export function denied(command: string): string | null {
  const line = command.replaceAll('\\\n', ' ');
  if (!namesProd(line)) return null;
  for (const words of [...commands(line), ...expanded(line)]) {
    const how = parallelIn(words);
    if (how !== null) return how;
  }
  const away = backgrounded(line).map((part) => part.replaceAll(REDIRECTS, ''));
  return away.some((part) => namesProd(part) && !commands(part).every(local)) ? HOW.background : null;
}

export function decide(data: HookInput): PreToolUseOutput | null {
  if (callRoot(data) === null || data.tool_name !== 'Bash') return null;
  const command = text(data.tool_input?.['command']);
  const how = denied(command);
  return how === null ? null : output('deny', REASON(command.slice(0, 200), how));
}

if (import.meta.main) runHook(decide);
