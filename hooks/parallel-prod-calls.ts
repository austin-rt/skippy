// PreToolUse on Bash: refuses calls to a prod or vendor service made in parallel. A prod service limits what all its
// callers take together, not what one agent takes, and Stripe, OpenAI and Anthropic limit the account prod shares, so
// parallel reads can stop a service or use up prod's rate limit. It refuses a line that names a prod or vendor service and
// runs something other than a local tool several at a time: through xargs -P with more than one process, GNU parallel
// with more than one job, curl --parallel, or a command sent to the background with & that names the service itself. A
// local tool is one in LOCAL, alone or as every command of a shell string, so a search run in parallel that only names a
// host runs. It reads the code the line runs as well, inline, from a script file or from one the line writes first, and
// refuses one that names a prod or vendor service, or loads a vendor's SDK, and sends its calls at once. A file git has in
// its last commit is the repository's own code, and a test run answers its own calls, so both run. It is not a sandbox: a
// script that takes the host from a file or a module of its own, one whose name has no extension and one piped to a
// runtime are out of its scope. Any exception exits 0 with no decision.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { blankQuotes, commandIndex, commands, expanded, fullPath, HEREDOC_WORD, inFolders, type Placed, splitHeredocs,
  SUBSTITUTION, writtenFiles, type Words } from './shell-words.ts';
import { output, covered, runHook, scriptFile, settings, text, type HookInput, type PreToolUseOutput } from './lib.ts';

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
// GNU parallel's options that take the next word as their value, and the words that start its inputs.
const PARALLEL_VALUE = new Set(['-j', '--jobs', '-P', '--max-procs', '-N', '-n', '--max-args', '-L', '--max-lines', '-a',
  '--arg-file', '-d', '--delimiter', '-I', '--replace', '-S', '--sshlogin', '--slf', '--sshloginfile', '--delay', '--timeout',
  '--colsep', '-C', '--retries', '--halt', '--joblog', '--results', '--tmpdir', '--tagstring', '--workdir', '--wd', '-E',
  '--eof', '--memfree', '--load']);
const PARALLEL_INPUTS = /^::::?\+?$/u;
const NAMED_INPUTS = /^:::\+?$/u;
// What the job reader walks: a ; or newline, && or ||, a pipe, a background &, a parenthesis, a backtick, or a word. An &
// that is part of a redirect such as 2>&1 or &>, or an escaped \&, is none of them.
const TOKEN = /[;\n]|&&|\|\||\|&?|(?<![&>|<\\])&(?![&>])|[()]|(?<!\\)`|[^\s;&|()`]+/gu;
// A coprocess, which bash runs in the background with no &.
const COPROC = /^\s*coproc(?!\S)/u;
const AND_OR = /&&|\|\|/gu;
// The compound commands bash runs, and sends to the background, as one job, each with the word that closes it.
const OPENS = new Map([['{', '}'], ['(', ')'], ['if', 'fi'], ['for', 'done'], ['while', 'done'], ['until', 'done'],
  ['select', 'done'], ['case', 'esac'], ['`', '`']]);
// Words after which a new command starts.
const LEADS = new Set(['{', '(', 'if', 'while', 'until', 'then', 'do', 'else', 'elif', '!', '}', ')', 'fi', 'done', 'esac', ';',
  '\n', '&', '&&', '||', '|', '|&', '`', 'coproc']);
// A compound's own words, and the headers that list words for it to run over rather than run anything.
const KEYWORDS = new Set([...LEADS, 'in']);
const HEADERS = new Set(['for', 'select', 'case']);
// What ends a simple command, read outside quotes.
const SEPARATORS = new Set([';', '\n', '&', '&&', '||', '|', '|&']);
// A word as bash splits it, and the quoting bash takes away from it: single quotes, double quotes and a backslash.
const WORD = /(?:'[^']*'?|"(?:[^"\\]|\\.)*"?|\\.?|[^\s'"\\])+/gsu;
const QUOTING = /'([^']*)'?|"((?:[^"\\]|\\.)*)"?|\\(.?)/gsu;
// NAME=value, which the line may use as $NAME.
const ASSIGNMENT = /(?<![\w$])([A-Za-z_]\w*)=(\S+)/gu;
// A vendor's SDK, whose calls name no host: from 'stripe', require('openai'), import anthropic.
const SDK = /\b(?:from|import|require)\b[\s('"]+(?:stripe|openai|anthropic|@anthropic-ai\/sdk)(?![\w./-])/u;
// What sends calls at once in TypeScript, JavaScript and Python. Promise.race is left out, since it puts a time limit on
// one call.
const AT_ONCE = new RegExp([String.raw`\bPromise\s*\.\s*(?:all(?:Settled)?|any)\b`, String.raw`\.forEach\(\s*async\b`,
  String.raw`\.forEach\([^;{]*\bfetch\(`, String.raw`\basyncio\s*\.\s*(?:gather|create_task|TaskGroup|as_completed)\b`,
  String.raw`\b(?:Thread(?:Pool)?|(?:Thread|Process)PoolExecutor)\(`, String.raw`\bmultiprocessing\b`].join('|'), 'u');
const RUNTIME = /^(?:node|tsx|ts-node|jiti|bun|deno|uv|(?:.+-)?python[\d.]*)$/u;
// The options whose next word is code, and << as the word splitter gives a heredoc.
const INLINE = new Set<string | undefined>(['-c', '-e', '-p', '-pe', '--eval', '--print', '<<']);
const INLINE_JOINED = /^--(?:eval|print)=/u;
// The options that read a script without running it, or that run a module over it: node's --test and --check, a shell's
// -n and Python's -m, as in python3 -m pytest.
const ONLY_CHECKS = new Set(['--test', '--check', '-n', '-m']);
// node's options that load a file before the script.
const LOADS = new Set<string | undefined>(['-r', '--require', '--import', '--loader', '--experimental-loader']);
// What runs the command after it, a shell script such as time-limit.sh included, and what a runner is given before it: an
// option, a count or a time, or NAME=value.
const RUNNER = /^(?:sudo|env|time|command|exec|nohup|timeout|nice|source|\.|.+\.(?:ba|z)?sh)$/u;
const RUNNER_GIVEN = /^(?:-.*|\d[\d.]*[smhd]?|\w+=.*)$/su;
const SCRIPT = /\.(?:[cm]?[jt]sx?|py|(?:ba|z)?sh)$/u;
const SHELL_SCRIPT = /\.(?:ba|z)?sh$/u;
// How many shell scripts deep, each run by the one before, the hook reads.
const MAX_DEPTH = 3;
// How a line runs calls at once, as the reason names it.
export const HOW: Readonly<Record<'xargs' | 'parallel' | 'curl' | 'background' | 'script', string>> = {
  script: 'from code it runs that sends its calls at once',
  xargs: 'through xargs -P',
  parallel: 'through parallel',
  curl: 'through curl --parallel',
  background: 'from a command sent to the background with &',
};
const REASON = (call: string, how: string): string =>
  `skippy/hooks/parallel-prod-calls.ts denied \`${call}\`: it calls a prod or vendor service ${how}. No prod service limits `
  + 'what one agent takes, and a vendor limits the account prod shares, so parallel calls can stop a prod service or use '
  + 'up its rate limit. Make the calls one at a time, in the smallest piece that answers the question: a filter, a count, '
  + 'one record by id, or the log that already holds the answer. If this call reaches no prod '
  + 'or vendor service, fix the match in hooks/parallel-prod-calls.ts in austin-rt/skippy.';

interface Job {
  text: string;
  background: boolean;
}

/** A compound the job reader is inside: where its current job starts, the word that closes it, and the compound around
 * it. */
interface Frame {
  start: number;
  closer: string;
  parent?: Frame;
}

/** A simple command the command reader is inside: where it starts, and the one around it. */
interface Span {
  start: number;
  parent?: Span;
}

const name = (word: string | undefined): string => path.basename(word ?? '');

/** Whether text names a prod or vendor service: a host or script the settings name, or the Stripe CLI as a command. */
function namesProd(line: string): boolean {
  return prod().test(line) || [...commands(line), ...expanded(line)].some((w) => name(w[commandIndex(w, STRIPE)]) === 'stripe');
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

/** The command GNU parallel runs, the words after its own options and their values up to its first input marker, and
 * its inputs when the words give them all after ::: or :::+, or null when it reads them from a file or its input. */
function parallelParts(args: Words): [command: Words, inputs: Words | null] {
  let at = 0;
  while (args[at]?.startsWith('-') === true) at += PARALLEL_VALUE.has(String(args[at])) ? 2 : 1;
  const first = args.findIndex((w, k) => k >= at && PARALLEL_INPUTS.test(w));
  if (first === -1) return [args.slice(at), null];
  const inputs = args.slice(first);
  const named = inputs.every((w) => !PARALLEL_INPUTS.test(w) || NAMED_INPUTS.test(w));
  return [args.slice(at, first), named ? inputs.filter((w) => !PARALLEL_INPUTS.test(w)) : null];
}

/** Whether GNU parallel runs a local tool, reading a command given as one quoted word as a command line of its own. With
 * no command it runs each input as one, so those are read instead, and inputs it reads elsewhere count as calls. */
function parallelRunsLocal(args: Words): boolean {
  const [run, inputs] = parallelParts(args);
  if (run.length > 0) return (run.length === 1 ? commands(String(run[0])) : [run]).every(local);
  return inputs?.every((input) => commands(input).every(local)) === true;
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

/** The line's jobs, each the and-or list a ;, a newline or a background & ends, with whether & sends it to the
 * background. A compound command, a { } group, a ( ) subshell, a loop or an if or case, is part of the job around it, so
 * an & after it sends the whole compound away, and the jobs inside it are read too. */
function jobs(line: string): Job[] {
  const [head] = splitHeredocs(line);
  const [blanked] = blankQuotes(head, true);
  const found: Job[] = [];
  let frame: Frame = { start: 0, closer: '' };
  let commandStart = true;
  for (const token of blanked.matchAll(TOKEN)) {
    const [word] = token;
    const opens = OPENS.get(word);
    if (word === ';' || word === '\n' || word === '&') {
      found.push({ text: head.slice(frame.start, token.index), background: word === '&' });
      frame.start = token.index + 1;
    } else if (frame.parent !== undefined && word === frame.closer && (commandStart || word === ')' || word === '`')) {
      found.push({ text: head.slice(frame.start, token.index), background: false });
      frame = frame.parent;
    } else if (opens !== undefined && (commandStart || word === '(' || word === '`')) {
      frame = { start: token.index + word.length, closer: opens, parent: frame };
    }
    commandStart = LEADS.has(word);
  }
  for (let open: Frame | undefined = frame; open !== undefined; open = open.parent) {
    found.push({ text: head.slice(open.start), background: false });
  }
  return found;
}

/** Whether a job runs only local tools, past its compounds' own words and the word lists of a for, select or case, with
 * the commands inside $( ) or backticks, a header's included. */
function localJob(text: string): boolean {
  return expanded(text).every((words) => {
    const k = words.findIndex((w) => !KEYWORDS.has(w));
    return k === -1 || HEADERS.has(String(words[k])) || local(words.slice(k));
  });
}

/** The line's simple commands as written, cut where bash cuts them. A ( ) stays in the command around it, so a $( )
 * does, and the commands inside it are read as well. */
function simpleCommands(line: string): string[] {
  const [head] = splitHeredocs(line);
  const [blanked] = blankQuotes(head, true);
  const found: string[] = [];
  let span: Span = { start: 0 };
  for (const token of blanked.matchAll(TOKEN)) {
    const [word] = token;
    const end = token.index + word.length;
    if (word === '(') span = { start: end, parent: span };
    else if (word === ')' && span.parent !== undefined) {
      found.push(head.slice(span.start, token.index));
      span = span.parent;
    } else if (SEPARATORS.has(word)) {
      found.push(head.slice(span.start, token.index));
      span.start = end;
    }
  }
  return [...found, head.slice(span.start)];
}

/** The words bash passes a simple command, with its quotes and escapes taken away, so eval, ssh and a shell's -c get
 * the text bash gives them. */
const bashWords = (text: string): string[] => [...text.matchAll(WORD)].map(([word]) => word.replaceAll(QUOTING,
  (_, single?: string, double?: string, escaped?: string) =>
    single ?? double?.replaceAll(/\\([$`"\\])/gu, '$1') ?? String(escaped)));

/** The command lines a line runs inside it, each with whether it runs on a prod host: a shell's -c string, eval's
 * words, and the remote command of an ssh to a prod host. */
function innerLines(line: string): [text: string, onProd: boolean][] {
  const [, bodies] = splitHeredocs(line);
  // The heredocs on a command's input, which a shell or an ssh runs as its script.
  const scripts = (args: Words, onProd: boolean): [string, boolean][] => args.flatMap((w): [string, boolean][] => {
    const n = HEREDOC_WORD.exec(w)?.[1];
    return n === undefined ? [] : [[String(bodies[Number(n)]), onProd]];
  });
  return simpleCommands(line).map(bashWords).flatMap((words) => {
    const found: [string, boolean][] = [];
    // Every word, not only the command's first, since a case item, a function body or exec -a starts its simple command.
    // eval and an ssh to a prod host pass on every word after them, so reading theirs reads the rest.
    let end = words.length;
    for (let at = 0; at < end; at += 1) {
      const called = name(words[at]);
      const args = words.slice(at + 1, end);
      if (called === 'eval') return [...found, [args.join(' '), false]];
      const host = called === 'ssh' ? args.findIndex((w) => prod().test(w)) : -1;
      if (host !== -1) {
        // ssh runs its input as the script only with no remote command, or a shell with no -c as it.
        const remote = args.slice(host + 1);
        const [runs, ...options] = bashWords(remote.filter((w) => !HEREDOC_WORD.test(w)).join(' '));
        const script = runs === undefined || (SHELLS.has(name(runs)) && !options.some((w) => SHELL_STRING_FLAG.test(w)));
        found.push([remote.join(' '), true], ...(script ? scripts(args, true) : []));
        end = at + host + 2;
      }
      const flag = args.findIndex((w) => SHELL_STRING_FLAG.test(w));
      const run: [string, boolean][] = flag === -1 ? scripts(args, false) : [[String(args[flag + 1]), false]];
      if (SHELLS.has(called)) found.push(...run);
    }
    return found;
  });
}

/** The text with each $( ) or backtick substitution made one word of the same length, so an option keeps its value, as in
 * xargs -P $(nproc). */
function wholeSubstitutions(text: string): string {
  let out = text;
  for (const found of blankQuotes(text)[0].matchAll(SUBSTITUTION)) {
    out = out.slice(0, found.index) + '$'.padEnd(found[0].length, '_') + out.slice(found.index + found[0].length);
  }
  return out;
}

/** A job's pipelines, which its && and || run one after another. */
function pipelines(job: string): string[] {
  const [blanked] = blankQuotes(job, true);
  const cuts = [...blanked.matchAll(AND_OR)].map((m) => m.index);
  return [...cuts, job.length].map((end, k) => job.slice(k === 0 ? 0 : Number(cuts[k - 1]) + 2, end));
}

/** Why this shell command is denied, or null. onProd says it runs on a prod host, so every call in it is a prod call. */
export function denied(command: string, onProd = false): string | null {
  const line = command.replaceAll('\\\n', ' ');
  if (!onProd && !namesProd(line)) return null;
  // A variable the line sets to a prod address names the service wherever the line uses it.
  const held = [...line.matchAll(ASSIGNMENT)].filter((m) => namesProd(String(m[2]))).map((m) => String(m[1]));
  const reachesProd = (text: string): boolean => onProd || namesProd(text)
    || held.some((v) => new RegExp(String.raw`\$\{?${v}(?!\w)`, 'u').test(text));
  for (const job of jobs(line)) {
    for (const pipeline of pipelines(job.text).filter(reachesProd)) {
      for (const words of [...commands(pipeline), ...commands(wholeSubstitutions(pipeline))]) {
        const how = parallelIn(words);
        if (how !== null) return how;
      }
    }
    if ((job.background || COPROC.test(job.text)) && reachesProd(job.text) && !localJob(job.text)) return HOW.background;
  }
  for (const [inner, there] of innerLines(line)) {
    const how = denied(inner, onProd || there);
    if (how !== null) return how;
  }
  return null;
}

/** The words a command gives the runtime or shell it runs, none when it runs neither. */
function programWords(words: Words): Words {
  const at = words.findIndex((w) => RUNTIME.test(name(w)) || SHELLS.has(name(w)));
  return at === -1 ? [] : words.slice(at + 1);
}

/** What a command runs by name: its program, past each runner, such as env or a script given a command to run. */
function byName(words: Words): Words {
  const ran: Words = [];
  for (const word of words.filter((w) => !KEYWORDS.has(w) && !RUNNER_GIVEN.test(w))) {
    ran.push(word);
    if (!RUNNER.test(name(word))) break;
  }
  return ran;
}

/** The script files a command runs: the one it gives a runtime or a shell, with what that one runs when it is a shell
 * script given a command, or those it runs by name. */
function scriptsRun(words: Words): Words {
  const args = programWords(words);
  if (args.length === 0) return byName(words).filter((w) => SCRIPT.test(w));
  const first = args.findIndex((w, k) => SCRIPT.test(w) && !LOADS.has(args[k - 1]));
  if (first === -1 || args.slice(0, first).some((w) => ONLY_CHECKS.has(w))) return [];
  const file = String(args[first]);
  return [file, ...(SHELL_SCRIPT.test(file) ? scriptsRun(args.slice(first + 1)) : [])];
}

/** Whether git has a file in the last commit, which makes it the repository's own code. */
const committed = (file: string): boolean =>
  spawnSync('git', ['-C', path.dirname(file), 'cat-file', '-e', `HEAD:./${path.basename(file)}`], { stdio: 'ignore' }).status === 0;

/** Whether code sends calls to a prod or vendor service at once, where named says the command that runs it names one. */
const sendsAtOnce = (code: string, named: boolean): boolean =>
  AT_ONCE.test(code) && (named || prod().test(code) || SDK.test(code));

/** The files a line writes from a heredoc, each with its text. */
const writtenOnLine = (run: Placed[]): Map<string, string> => new Map(run.flatMap(([words, folder]) => {
  const at = words.indexOf('<<');
  return at === -1 ? [] : writtenFiles(words).map((file): [string, string] => [fullPath(file, folder), String(words[at + 1])]);
}));

/** Whether the code a line runs, inline, from a script file or from one the line writes first, sends calls to a prod or
 * vendor service at once. onProd says what runs the line names one. */
function codeSendsAtOnce(line: string, cwd: string, onProd = false, depth = 0): boolean {
  const given = onProd || [...line.matchAll(ASSIGNMENT)].some((m) => namesProd(String(m[2])));
  const run = inFolders(line, cwd, true);
  const written = writtenOnLine(run);
  return run.some(([words, folder]) => {
    if (local(words)) return false;
    const named = given || namesProd(words.join(' '));
    const fileSends = (file: string): boolean => {
      const code = written.get(file) ?? scriptFile(file) ?? '';
      const sends = SHELL_SCRIPT.test(file)
        ? denied(code, named) !== null || (depth < MAX_DEPTH && codeSendsAtOnce(code, folder, named, depth + 1))
        : sendsAtOnce(code, named);
      return sends && (written.has(file) || !committed(file));
    };
    return programWords(words).some((word, k, args) => (INLINE.has(args[k - 1]) || INLINE_JOINED.test(word)) && sendsAtOnce(word, named))
      || scriptsRun(words).some((file) => fileSends(fullPath(file, folder)));
  });
}

export function decide(data: HookInput): PreToolUseOutput | null {
  if (!covered(data, true) || data.tool_name !== 'Bash') return null;
  const command = text(data.tool_input?.['command']);
  const how = denied(command) ?? (codeSendsAtOnce(command, data.cwd ?? process.cwd()) ? HOW.script : null);
  return how === null ? null : output('deny', REASON(command.slice(0, 200), how));
}

if (import.meta.main) runHook(decide);
