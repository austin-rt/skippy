// PreToolUse on Bash: refuses calls to a prod or vendor service made in parallel. A prod service limits what all its
// callers take together, not what one agent takes, and Stripe, OpenAI and Anthropic limit the account prod shares, so
// parallel reads can stop a service or use up prod's rate limit. It refuses a line that names a prod or vendor service and
// runs something other than a local tool several at a time: through xargs -P with more than one process, GNU parallel
// with more than one job, curl --parallel, or a command sent to the background with & that names the service itself. A
// local tool is one in LOCAL, alone or as every command of a shell string, so a search run in parallel that only names a
// host runs. It reads the code the line runs as well, inline, from a script file or from one the line writes first, and
// refuses one that names a prod or vendor service, or loads a vendor's SDK, and sends its calls at once. A file unchanged
// since git's last commit is the repository's own code, and a test run answers its own calls, so both run. It is not a
// sandbox. Out of its scope are a script that takes the host from a file or a module of its own, one whose name has no
// extension, one piped to a runtime, one given by its name alone to a shell script that runs it (time-limit.sh 60
// ./reads.mts), one named through a substitution other than $(dirname "$0"), and one more than MAX_DEPTH shell scripts
// deep. Any exception exits 0 with no decision.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { blankQuotes, commandIndex, commands, expanded, fullPath, HEREDOC_WORD, inFolders, type Placed, splitHeredocs,
  restoreHeredocs, SUBSTITUTION, withoutRedirects, writtenFiles, type Words } from './shell-words.ts';
import { MAX_OUTPUT, output, covered, runHook, scriptFile, settings, text, type HookInput, type PreToolUseOutput } from './lib.ts';

// The vendor APIs whose account prod shares, and the prod hosts, boxes and scripts the settings name.
const VENDORS = String.raw`api\.(?:stripe|openai|anthropic)\.com`;
const prod = (): RegExp => new RegExp([...settings.prod, VENDORS].join('|'), 'u');
// The Stripe CLI calls Stripe's API, so it names the service when it runs, not when another command names it.
const STRIPE = new Set(['stripe']);
// Tools that only work on local files and text.
const LOCAL = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'wc', 'cat', 'head', 'tail', 'cut', 'sort', 'uniq', 'tr',
  'jq', 'yq', 'sed', 'awk', 'ls', 'stat', 'file', 'du', 'echo', 'printf', 'basename', 'dirname', 'realpath', 'readlink',
  'shasum', 'md5', 'md5sum', 'sha256sum', 'git', 'diff', 'cmp', 'test', 'true']);
// What writes out the words or the heredoc it is given.
const WRITES_OUT = new Set(['echo', 'printf', 'cat']);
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
const AT_ONCE = new RegExp([String.raw`\bPromise\s*\.\s*(?:all(?:Settled)?|any)\b`,
  String.raw`\basyncio\s*\.\s*(?:gather|create_task|TaskGroup|as_completed)\b`,
  String.raw`\b(?:Thread(?:Pool)?|(?:Thread|Process)PoolExecutor)\(`, String.raw`\bmultiprocessing\b`].join('|'), 'u');
// A forEach, which waits for none of the calls its callback makes: one that is async, or that holds a fetch.
const EACH = /\.forEach\(/gu;
const EACH_CALLS = /^\s*async\b|\bfetch\(/u;
// A quoted string in code, whose parentheses close nothing.
const CODE_STRING = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/gu;
const RUNTIME = /^(?:node|tsx|ts-node|jiti|bun|deno|uv|(?:.+-)?python[\d.]*)$/u;
// The options whose next word is code, and << as the word splitter gives a heredoc.
const INLINE = new Set<string | undefined>(['-c', '-e', '-p', '-pe', '--eval', '--print', '<<']);
const INLINE_JOINED = /^--(?:eval|print)=/u;
// What reads a script without running it, or runs it as a test, when it comes before the script, by the program it is given
// to. After python's -c the script is only an argument.
const ONLY_CHECKS: [RegExp, Set<string>][] = [[/^(?:ba|z|da)?sh$/u, new Set(['-n'])], [/^(?:deno|bun)$/u, new Set(['test', 'check', 'lint', 'fmt'])],
  [/python[\d.]*$/u, new Set(['-c'])]];
// node's, and those of what runs on it.
const NODE_CHECKS = new Set(['--test', '--check', '-c']);
// uv's options that take the next word as their value.
const UV_VALUE = new Set<string | undefined>(['--with', '--with-requirements', '--with-editable', '--group', '--no-group', '--only-group', '--extra',
  '--no-extra', '--package', '--project', '--directory', '--env-file', '--index', '--default-index', '--python', '-p']);
// The modules Python's -m runs that run the script they are given. Every other one only works on it, as pytest does.
const RUNS_SCRIPT = new Set<string | undefined>(['cProfile', 'profile', 'pdb', 'trace', 'coverage']);
// The options that load a file or a package before the script.
const LOADS = new Set<string | undefined>(['-r', '--require', '--import', '--loader', '--experimental-loader', '--preload', '--with']);
// What runs the command after it, and what a runner is given before it: an option, a count or a time, or NAME=value.
const RUNNER = /^(?:sudo|env|time|command|exec|nohup|timeout|nice|source|\.)$/u;
const RUNNER_GIVEN = /^(?:-.*|\d[\d.]*[smhd]?|\w+=.*)$/su;
const SCRIPT = /\.(?:[cm]?[jt]sx?|py|(?:ba|z)?sh)$/u;
const SHELL_SCRIPT = /\.(?:ba|z)?sh$/u;
// The folder a shell script sits in, as the script names it.
const OWN_FOLDER = /\$\(\s*dirname\s+(?:--\s+)?"?\$\{?(?:0|BASH_SOURCE(?:\[0\])?)\}?"?\s*\)/gu;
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

/** A pipe: where its pipeline starts, where it stands, and where the pipeline ends once that is read. */
interface Pipe {
  from: number;
  at: number;
  to?: number;
}

/** A job's text, whether & sends it to the background, and each of its own pipes as the text before it and after it. */
interface Job {
  text: string;
  background: boolean;
  pipes: [before: string, after: string][];
}

/** A compound the job reader is inside: where its current job and pipeline start, the job's pipes, the word that closes
 * it, and the compound around it. */
interface Frame {
  start: number;
  pipeline: number;
  pipes: Pipe[];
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
  const opened = (start: number, closer: string, parent?: Frame): Frame =>
    ({ start, pipeline: start, pipes: [], closer, ...(parent === undefined ? {} : { parent }) });
  const ended = (of: Frame, end: number, background: boolean): void => {
    found.push({ text: head.slice(of.start, end), background,
      pipes: of.pipes.map(({ from, at, to = end }) => [head.slice(from, at), head.slice(at, to).replace(/^\|&?/u, '')]) });
  };
  let frame = opened(0, '');
  let commandStart = true;
  for (const token of blanked.matchAll(TOKEN)) {
    const [word] = token;
    const opens = OPENS.get(word);
    const after = token.index + word.length;
    if (word === ';' || word === '\n' || word === '&') {
      ended(frame, token.index, word === '&');
      Object.assign(frame, { start: after, pipeline: after, pipes: [] });
    } else if (word === '|' || word === '|&') {
      frame.pipes.push({ from: frame.pipeline, at: token.index });
    } else if (word === '&&' || word === '||') {
      for (const pipe of frame.pipes) pipe.to ??= token.index;
      frame.pipeline = after;
    } else if (frame.parent !== undefined && word === frame.closer && (commandStart || word === ')' || word === '`')) {
      ended(frame, token.index, false);
      frame = frame.parent;
    } else if (opens !== undefined && (commandStart || word === '(' || word === '`')) {
      frame = opened(after, opens, frame);
    }
    commandStart = LEADS.has(word);
  }
  for (let open: Frame | undefined = frame; open !== undefined; open = open.parent) ended(open, head.length, false);
  return found;
}

/** Whether a job runs only local tools, past its compounds' own words, its redirects and the word lists of a for, select
 * or case, with the commands inside $( ) or backticks, a header's included. */
function localJob(text: string): boolean {
  return expanded(text).map(withoutRedirects).every((words) => {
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

/** The variables a line sets to a prod address. */
const heldIn = (line: string): string[] =>
  [...line.matchAll(ASSIGNMENT)].filter((m) => namesProd(String(m[2]))).map((m) => String(m[1]));

/** Whether text names a prod or vendor service, itself or through one of the variables that hold its address. */
const reaches = (text: string, held: string[]): boolean =>
  namesProd(text) || held.some((v) => new RegExp(String.raw`\$\{?${v}(?!\w)`, 'u').test(text));

/** Why this shell command is denied, or null. onProd says it runs on a prod host, so every call in it is a prod call. */
export function denied(command: string, onProd = false): string | null {
  const line = command.replaceAll('\\\n', ' ');
  if (!onProd && !namesProd(line)) return null;
  // A variable the line sets to a prod address names the service wherever the line uses it.
  const held = heldIn(line);
  const reachesProd = (text: string): boolean => onProd || reaches(text, held);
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

/** Where a command names the runtime or shell it runs, or -1. */
const programAt = (words: Words): number => words.findIndex((w) => RUNTIME.test(name(w)) || SHELLS.has(name(w)));

/** The words a command gives the runtime or shell it runs, none when it runs neither. */
function programWords(words: Words): Words {
  const at = programAt(words);
  return at === -1 ? [] : words.slice(at + 1);
}

/** What a command runs by name: its program, past each runner, such as env. */
function byName(words: Words): Words {
  const ran: Words = [];
  for (const word of words.filter((w) => !KEYWORDS.has(w) && !RUNNER_GIVEN.test(w))) {
    ran.push(word);
    if (!RUNNER.test(name(word))) break;
  }
  return ran;
}

/** Whether the words between a program and a script say it is only checked, or run as a test. */
function onlyChecked(program: string, before: Words): boolean {
  const module = before.indexOf('-m');
  if (module !== -1) return !RUNS_SCRIPT.has(before[module + 1]);
  const checks = ONLY_CHECKS.find(([runs]) => runs.test(program))?.[1] ?? NODE_CHECKS;
  if (program !== 'uv') return before.some((w) => checks.has(w));
  // uv runs the script itself, or the tool it is given, which works on the script unless it is a runtime.
  const at = before.findIndex((w, k) => w !== 'run' && !w.startsWith('-') && !UV_VALUE.has(before[k - 1]));
  const tool = name(before[at]);
  return at !== -1 && (RUNTIME.test(tool) ? onlyChecked(tool, before.slice(at + 1)) : !RUNS_SCRIPT.has(tool));
}

/** The script files a command runs: those it runs by name, and the one it gives a runtime or a shell, with what that one
 * gives a runtime in turn when it is a shell script. */
function scriptsRun(words: Words): Words {
  const args = programWords(words);
  const named = byName(words).filter((w) => SCRIPT.test(w));
  const first = args.findIndex((w, k) => SCRIPT.test(w) && !w.startsWith('-') && !LOADS.has(args[k - 1]));
  if (first === -1 || onlyChecked(name(words[programAt(words)]), args.slice(0, first))) return named;
  const file = String(args[first]);
  const given = args.slice(first + 1);
  return [...named, file, ...(SHELL_SCRIPT.test(file) && programWords(given).length > 0 ? scriptsRun(given) : [])];
}

/** The code a command gives a shell with -c, behind a runner the line reader does not know, such as time-limit.sh. */
function shellCode(words: Words): string | undefined {
  const shell = words.findIndex((w) => SHELLS.has(name(w)));
  const flag = shell === -1 ? -1 : words.findIndex((w, k) => k > shell && SHELL_STRING_FLAG.test(w));
  return flag === -1 ? undefined : words[flag + 1];
}

/** Whether a file, or the one a link names, holds what git's last commit holds, which makes it the repository's own code. */
function committed(link: string, code: string): boolean {
  const file = fs.existsSync(link) ? fs.realpathSync(link) : link;
  return spawnSync('git', ['-C', path.dirname(file), 'show', `HEAD:./${path.basename(file)}`], { encoding: 'utf8', maxBuffer: MAX_OUTPUT })
    .stdout === code;
}

/** Code up to the parenthesis that closes the one it starts inside. */
function upToClose(code: string): string {
  let depth = 1;
  for (const paren of code.matchAll(/[()]/gu)) {
    depth += paren[0] === '(' ? 1 : -1;
    if (depth === 0) return code.slice(0, paren.index);
  }
  return code;
}

/** Whether a forEach in code starts calls it does not wait for. */
function eachSends(code: string): boolean {
  const plain = code.replaceAll(CODE_STRING, (quoted) => '_'.repeat(quoted.length));
  return [...plain.matchAll(EACH)].some((each) => EACH_CALLS.test(upToClose(plain.slice(each.index + each[0].length))));
}

/** Whether code sends calls to a prod or vendor service at once, where named says the command that runs it names one. */
const sendsAtOnce = (code: string, named: boolean): boolean =>
  (named || prod().test(code) || SDK.test(code)) && (AT_ONCE.test(code) || eachSends(code));

/** The files a line writes from a heredoc, each with its text. */
const writtenOnLine = (run: Placed[]): [file: string, code: string][] => run.flatMap(([words, folder]) => {
  const at = words.indexOf('<<');
  return at === -1 ? [] : writtenFiles(words).map((file): [string, string] => [fullPath(file, folder), String(words[at + 1])]);
});

/** The name of the program a command starts with, past the words of the compound around it, such as then. */
const leading = (words: Words): string => name(words.find((w) => !KEYWORDS.has(w)));

/** Whether a line exports a variable that holds a prod address, which every command after it can read. */
const exportsProd = (line: string, held: string[]): boolean =>
  commands(line).some((words) => leading(words) === 'export' && words.some((w) => reaches(w, held) || held.includes(w)));

/** The commands of a line that a pipe feeds the address of a prod or vendor service, written out before it. What a call
 * to one answers is no address. */
function fedProd(line: string, held: string[]): Words[] {
  const [, bodies] = splitHeredocs(line);
  return jobs(line).flatMap(({ pipes }) => pipes)
    .filter(([before]) => expanded(restoreHeredocs(before, bodies)).some((words) => WRITES_OUT.has(leading(words)) && reaches(words.join(' '), held)))
    .flatMap(([, after]) => expanded(restoreHeredocs(after, bodies)));
}

/** Whether two commands are one, where only the first still has its variables as written. */
const same = (written: Words, words: Words): boolean =>
  written.length === words.length && written.every((w, k) => w === words[k] || w.includes('$'));

/** What is known of a line a script holds: whether what runs it names a prod or vendor service, how many shell scripts
 * deep it is, the files written before it with their text, and whether it is in git's last commit. */
interface Within {
  onProd: boolean;
  depth: number;
  written: ReadonlyMap<string, string>;
  own: boolean;
}

/** Whether the code a line runs, inline, from a script file or from one written before it runs, sends calls to a prod or
 * vendor service at once. */
function codeSendsAtOnce(line: string, cwd: string, within: Within = { onProd: false, depth: 0, written: new Map(), own: false }): boolean {
  const { onProd, depth, own } = within;
  const held = heldIn(line);
  const given = onProd || exportsProd(line, held);
  const fed = fedProd(line, held);
  const run = inFolders(line, cwd, true);
  // A file the repository's own code writes is its own too, so there is nothing to judge in it.
  const written = new Map([...within.written, ...writtenOnLine(run).map(([file, code]): [string, string] => [file, own ? '' : code])]);
  return run.some(([words, folder]) => {
    if (local(words)) return false;
    const named = given || namesProd(words.join(' ')) || fed.some((command) => same(command, words));
    const deeper = (code: string, inGit: boolean): boolean =>
      depth < MAX_DEPTH && codeSendsAtOnce(code, folder, { onProd: named, depth: depth + 1, written, own: inGit });
    const fileSends = (file: string): boolean => {
      const code = written.get(file) ?? scriptFile(file) ?? '';
      const inGit = (): boolean => !written.has(file) && committed(file, code);
      if (!SHELL_SCRIPT.test(file)) return sendsAtOnce(code, named) && !inGit();
      const shell = code.replaceAll(OWN_FOLDER, () => path.dirname(file));
      const unchanged = inGit();
      return (!unchanged && denied(shell, named) !== null) || deeper(shell, unchanged);
    };
    const inline = programWords(words).filter((word, k, args) => INLINE.has(args[k - 1]) || INLINE_JOINED.test(word));
    return (!own && inline.some((code) => sendsAtOnce(code, named))) || deeper(shellCode(words) ?? '', own)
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
