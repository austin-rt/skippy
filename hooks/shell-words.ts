// Reads a shell line the way the TypeScript hooks beside it need: command by command, word by word. Not a hook itself.
import os from 'node:os';
import path from 'node:path';

const OPERATORS = new Set(';&|()\n');
const WHITESPACE = new Set(' \t\r');
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
// One character a hook reads as a space in text it checks, for a RegExp with the u flag: what Python's str.isspace()
// takes, which is JavaScript's \s without U+FEFF and with the separators U+001C to U+001F and U+0085.
export const SPACE = String.raw`(?:[^\S\u{FEFF}]|[\x1c-\x1f\x85])`;
// git's global options that take the next word as their value, so that word is not the subcommand (git help git).
export const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env',
  '--attr-source']);
// git commit's short options that take a value, the rest of their word or the next one (git help commit).
export const COMMIT_VALUE_LETTERS = 'mFCct';
// git commit's short options whose value can only be attached, such as -uno and -S<keyid>.
export const COMMIT_ATTACHED_LETTERS = 'uS';
// git commit's long options that take the next word as their value when no = joins one (git help commit).
const COMMIT_LONG_VALUE = new Set(['--message', '--file', '--author', '--date', '--reuse-message', '--reedit-message', '--fixup',
  '--squash', '--template', '--cleanup', '--trailer', '--pathspec-from-file']);
// Words that open a command position, so the command after one is the one a hook is after.
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{']);
const opensCommand = (word: string): boolean => word === '!' || KEYWORDS.has(word);
// Words that run the command after them, with options of their own.
const RUNNERS = new Set<string | undefined>(['sudo', 'env', 'time', 'command', 'exec', 'nohup', 'timeout', 'xargs', 'nice']);
export const SHELLS = new Set(['bash', 'sh', 'zsh']);
export const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl']);
// Command-line HTTP clients: curl, wget, and httpie's http and https and xh.
export const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'https', 'xh']);
const DECLARATIONS = new Set<string | undefined>(['export', 'declare', 'local', 'readonly', 'typeset']);
// A shell's -c, or a cluster of its short options that ends in c (-lc, -ec), takes the code to run as the next word.
const SHELL_CODE_OPTION = /^-[a-zA-Z]*c$/u;
// $(...) with one level of parentheses inside, or `...`.
export const SUBSTITUTION = /\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/gu;
const MAX_DEPTH = 3;
const HEREDOC = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/uy;
const HEREDOC_MARKER = /<<HEREDOC(\d+)/gu;
export const HEREDOC_WORD = /^<<HEREDOC(\d+)$/u;
const OPERATOR = /(?<!<)<<(?!<)/gu;
// A here-string's operator, with its text when they are one word.
const HERE_STRING = /^\d*<<<([\s\S]+)?$/u;
// A # that starts a word, which the line it sits on has blanked when quoted.
const COMMENT = /(?:^|(?<=[\s;&|()]))#/u;
const RESTORED_END = 'SKIPPY_HEREDOC_END';
// Ends the word a substitution sits in, which no line can hold: NAME=$(...) sets NAME only once the substitution has run.
const UNFINISHED = '\0';
export const VARIABLE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/gu;
// cd's own options, which name no folder.
const CD_OPTION = /^(?:-[LPe@]+|--)$/u;

export type Words = string[];
type Quote = "'" | '"' | '$(' | '(';
// A command's words, or the ( or ) of a subshell around commands.
type Part = Words | '(' | ')';
interface Scope {
  cwd: string;
  previous: string;
}
// What walk read: each command with its folder, and where the line's own scope ended.
interface Walked {
  commands: [Words, string][];
  scope: Scope;
}

const OPERATOR_TOKEN = /^[;&|()\n]+$/u;
// The characters a backslash escapes inside double quotes, as bash reads them.
const ESCAPED_IN_DOUBLE = new Set(['"', '\\', '$', '`']);

/** The tokens of a line as POSIX shlex reads it with the operators as punctuation, and a backslash inside double quotes as bash
 * reads it: quotes and backslashes removed, a run
 * of operator characters one token. Throws on an unclosed quote or a trailing backslash. */
function tokens(line: string): string[] {
  const out: string[] = [];
  // A word can be empty, as '' is, so whether one is open is kept apart from its text.
  let word = '';
  let open = false;
  let quote: "'" | '"' | null = null;
  // Whether the character before was an unquoted < or >, which a & or | after it belongs to, as in 2>&1 and >|.
  let redirecting = false;
  const close = (): void => {
    if (open) out.push(word);
    word = '';
    open = false;
  };
  for (let i = 0; i < line.length; i += 1) {
    const c = line.charAt(i);
    const inRedirect = redirecting;
    redirecting = quote === null && (c === '<' || c === '>');
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (c === '\\' && line.charAt(i + 1) === '\n') {
      // bash drops a backslash and the newline after it, but in single quotes.
      i += 1;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && ESCAPED_IN_DOUBLE.has(line.charAt(i + 1))) word += line.charAt(++i);
      else word += c;
    } else if (WHITESPACE.has(c)) {
      close();
    } else if (inRedirect && (c === '&' || c === '|')) {
      word += c;
    } else if (c === '&' && line.charAt(i + 1) === '>') {
      close();
      word = c;
      open = true;
    } else if (OPERATORS.has(c)) {
      close();
      let run = c;
      while (OPERATORS.has(line.charAt(i + 1))) run += line.charAt(++i);
      out.push(run);
    } else if (c === '\\') {
      if (i + 1 >= line.length) throw new Error('no escaped character');
      word += line.charAt(++i);
      open = true;
    } else {
      if (c === "'" || c === '"') quote = c;
      else word += c;
      open = true;
    }
  }
  if (quote !== null) throw new Error('no closing quotation');
  close();
  return out;
}

/** Each command in a shell line as its words, with each ( and ) of an operator between them. An operator inside quotes
 * stays part of its word. */
function parts(line: string): Part[] {
  let found: string[];
  try {
    found = tokens(line);
  } catch {
    found = line.split(/([;&|()\n])|\s+/u).filter((t): t is string => Boolean(t));
  }
  const out: Part[] = [];
  let current: Words = [];
  for (const token of found) {
    if (OPERATOR_TOKEN.test(token)) {
      if (current.length) out.push(redirectsLast(current));
      current = [];
      for (const c of token) if (c === '(' || c === ')') out.push(c);
    } else {
      current.push(token);
    }
  }
  if (current.length) out.push(redirectsLast(current));
  return out;
}

/** Each command in a shell line as its list of words. An operator inside quotes stays part of its word. */
export const commands = (line: string): Words[] => parts(line).filter((part) => typeof part !== 'string');

/** The index of the word a command runs: past variable assignments, a leading ! and shell keywords such as then and do,
 * and past a runner such as sudo or env and its own options to the next word whose name is in names. */
export function commandIndex(words: Words, names: Set<string>, start = 0): number {
  const skipped = (w: string): boolean => opensCommand(w) || ASSIGNMENT.test(w);
  const i = words.findIndex((w, k) => k >= start && !skipped(w));
  if (i < 0) return words.length;
  if (!RUNNERS.has(words[i])) return i;
  const j = words.findIndex((w, k) => k > i && names.has(path.basename(w)));
  return j < 0 ? words.length : j;
}


/** Each option of a git commit's words with its value, in order, up to --: a long option with its value after = or,
 * when it takes one, in the next word, and each letter of a short cluster, where the first letter that takes a value
 * takes the rest of the word or the next one. The word after << is a heredoc's body, never an option. */
export const commitOptions = (args: Words): [name: string, value: string][] => commitWords(args)[0];

/** A redirect word, and one written apart from its target or heredoc body, which takes the next word with it. */
export const REDIRECT = /^\d*(?:&>|[<>])/u;
export const REDIRECT_ALONE = /^\d*(?:&>>?|>>?|>\||<>?|>&|<&|<<<?)$/u;

/** bw's options that take the next word as their value (bw --help, bw list --help, bw get --help). */
export const BW_VALUE_OPTIONS = new Set(['--session', '--search', '--url', '--folderid', '--collectionid', '--organizationid',
  '--itemid', '--output']);

/** The words with each redirect left out, a redirect written apart from its target taking the target with it. */
export const withoutRedirects = (words: Words): Words =>
  words.filter((word, k) => !REDIRECT.test(word) && !REDIRECT_ALONE.test(words[k - 1] ?? ''));

/** The words with each redirect in front of the command moved behind it, where bash reads it the same, so a hook finds the
 * command first. */
function redirectsLast(words: Words): Words {
  const opening: Words = [];
  const redirects: Words = [];
  let at = 0;
  for (; at < words.length; at += 1) {
    const word = String(words[at]);
    if (REDIRECT.test(word)) redirects.push(...words.slice(at, REDIRECT_ALONE.test(word) ? (at += 1) + 1 : at + 1));
    else if (opensCommand(word) || ASSIGNMENT.test(word)) opening.push(word);
    else break;
  }
  return [...opening, ...words.slice(at), ...redirects];
}

/** The positional words of a command, options and the value of each option in valued left out, and every word after --. */
export function positionals(args: Words, valued = new Set<string>()): Words {
  const found: Words = [];
  for (let i = 0; i < args.length; i += 1) {
    const word = String(args[i]);
    if (word === '--') return [...found, ...args.slice(i + 1)];
    if (word.startsWith('-')) {
      if (valued.has(word)) i += 1;
    } else found.push(word);
  }
  return found;
}

/** A git commit's options, as commitOptions gives them, and its paths: every word that is neither an option nor an
 * option's value, and every word after --. */
export function commitWords(args: Words): [options: [name: string, value: string][], paths: Words] {
  const found: [string, string][] = [];
  const paths: Words = [];
  let skip = false;
  for (const [k, word] of args.entries()) {
    if (skip) {
      skip = false;
      continue;
    }
    if (word === '--') {
      paths.push(...args.slice(k + 1));
      break;
    }
    if (REDIRECT.test(word)) {
      // a redirect names no path, and one written apart from its target or heredoc body takes the next word with it
      skip = REDIRECT_ALONE.test(word);
      continue;
    }
    if (!word.startsWith('-')) paths.push(word);
    const next = args[k + 1] ?? '';
    if (word.startsWith('--')) {
      const at = word.indexOf('=');
      skip = at < 0 && COMMIT_LONG_VALUE.has(word);
      found.push(at >= 0 ? [word.slice(0, at), word.slice(at + 1)] : [word, skip ? next : '']);
    } else if (word.startsWith('-')) {
      for (let at = 1; at < word.length; at += 1) {
        const letter = word.charAt(at);
        const attached = word.slice(at + 1);
        if (COMMIT_ATTACHED_LETTERS.includes(letter)) {
          found.push([`-${letter}`, attached]);
          break;
        }
        if (COMMIT_VALUE_LETTERS.includes(letter)) {
          skip = attached === '';
          found.push([`-${letter}`, skip ? next : attached]);
          break;
        }
        found.push([`-${letter}`, '']);
      }
    }
  }
  return [found, paths];
}

/** The text with every single-quoted span blanked to fill, and double-quoted ones too when blankDouble is set, keeping
 * its length, and the stack of quotes and $( still open at its end. Inside $(...) the shell starts unquoted again, even
 * within double quotes, and a backslash outside single quotes escapes the next character. */
export function blankQuotes(text: string, blankDouble = false, open: readonly Quote[] = [], fill = ' '): [string, Quote[]] {
  const stack = [...open];
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    const top = stack.at(-1);
    if (top === "'") {
      if (c === "'") stack.pop();
      out += fill;
      i += 1;
      continue;
    }
    if (c === '\\') {
      const pair = text.slice(i, i + 2);
      out += top === '"' && blankDouble ? fill.repeat(pair.length) : pair;
      i += 2;
      continue;
    }
    if (text.startsWith('$(', i)) {
      stack.push('$(');
      out += '$(';
      i += 2;
      continue;
    }
    if (top === '"') {
      if (c === '"') stack.pop();
      out += blankDouble ? fill : c;
    } else if (c === "'") {
      stack.push("'");
      out += fill;
    } else if (c === '"') {
      stack.push('"');
      out += blankDouble ? fill : c;
    } else {
      // A ( inside $( ), as in $(( )), is closed by its own ), not the substitution's.
      if (c === '(' && (top === '$(' || top === '(')) stack.push('(');
      else if (c === ')' && (top === '$(' || top === '(')) stack.pop();
      out += c;
    }
    i += 1;
  }
  return [out, stack];
}

/** Whether bash joins a line to the next: it ends in an unescaped backslash, outside single quotes and comments. The quotes
 * the lines before it left open are in open. */
const continues = (text: string, open: readonly Quote[]): boolean =>
  /(?<!\\)(?:\\\\)*\\$/u.test(blankQuotes(text, false, open, '_')[0]) && !COMMENT.test(blankQuotes(text, true, open, '_')[0]);

/** The line without its comments and with each heredoc body replaced by a marker word <<HEREDOC<n>, and the bodies by n.
 * Only a << outside quotes opens a heredoc, and a # that starts a word outside quotes ends its line. */
export function splitHeredocs(line: string): [string, string[]] {
  const kept: string[] = [];
  const bodies: string[][] = [];
  let end: string | null = null;
  let body: string[] = [];
  let stack: Quote[] = [];
  // <<- strips each body line's leading tabs.
  let stripsTabs = false;
  const lines = line.split('\n');
  for (let n = 0; n < lines.length; n += 1) {
    let text = String(lines[n]);
    if (end !== null) {
      if (text.trim() === end) end = null;
      else body.push(stripsTabs ? text.replace(/^\t+/u, '') : text);
      continue;
    }
    // bash joins the lines before it reads a comment or a heredoc on them.
    while (n + 1 < lines.length && continues(text, stack)) text = text.slice(0, -1) + String(lines[(n += 1)]);
    // Quotes blank to _, not a space, so a # right after a closing quote stays part of its word.
    let [masked] = blankQuotes(text, true, stack, '_');
    const comment = COMMENT.exec(masked);
    if (comment) {
      text = text.slice(0, comment.index);
      masked = masked.slice(0, comment.index);
    }
    let found: RegExpExecArray | null = null;
    for (const operator of masked.matchAll(OPERATOR)) {
      HEREDOC.lastIndex = operator.index;
      found = HEREDOC.exec(text);
      if (found) break;
    }
    if (found) {
      // HEREDOC's second group, the delimiter, takes part in every match.
      end = String(found[2]);
      stripsTabs = found[0].startsWith('<<-');
      text = `${text.slice(0, found.index)} <<HEREDOC${String(bodies.length)} ${text.slice(found.index + found[0].length)}`;
      body = [];
      bodies.push(body);
    }
    [, stack] = blankQuotes(text, true, stack);
    kept.push(text);
  }
  return [kept.join('\n'), bodies.map((body) => body.join('\n'))];
}

/** An end word for a restored heredoc that no line of its body is, so a heredoc restored inside it cannot end it. */
function restoredEnd(body: string): string {
  const lines = new Set(body.split('\n').map((line) => line.trim()));
  let end = RESTORED_END;
  while (lines.has(end)) end += '_';
  return end;
}

/** The text with each <<HEREDOC<n> marker put back as a heredoc holding body n, so a command read again from it, such as
 * one inside a substitution, gets its body. */
export function restoreHeredocs(text: string, bodies: readonly string[]): string {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const found = [...line.matchAll(HEREDOC_MARKER)].map((m) => Number(m[1]));
    const ends = found.map((n) => restoredEnd(bodies[n] ?? ''));
    let k = 0;
    lines.push(line.replaceAll(HEREDOC_MARKER, () => `<<'${String(ends[k++])}'`));
    found.forEach((n, i) => lines.push(bodies[n] ?? '', String(ends[i])));
  }
  return lines.join('\n');
}

/** Each command of a line as its words, as the shell runs it: $NAME and ${NAME} hold what an earlier NAME=value in the
 * line gave them, on its own or after a declaration. The commands in a $(...) or backtick substitution outside single
 * quotes, an eval, a bash, sh or zsh -c string and a heredoc or here-string fed to a shell count as commands of the
 * line. A heredoc fed to anything else becomes the words << and its body, and is never read as commands. */
export const expanded = (line: string): Words[] => walk(line, 0, new Map(), { cwd: '', previous: '' }).commands.map(([words]) => words);

/** Where a command's cd stands: the first word past the words that open a command, or -1 when it runs no cd. No runner
 * skip as in commandIndex, since in env touch cd a, the cd is an operand. */
function cdIndex(words: Words): number {
  const at = words.findIndex((word) => !opensCommand(word));
  return words[at] === 'cd' ? at : -1;
}

/** The folder a cd's arguments move to, past its own options, with - for the folder before. */
function cdTarget(args: Words, scope: Scope): string {
  const folder = args.find((arg) => !CD_OPTION.test(arg));
  return folder === '-' ? scope.previous : fullPath(folder ?? '~', scope.cwd);
}

/** expanded() with the folder each command runs in, from start. A cd moves the commands after it in its own ( ),
 * substitution or shell string, and none after it closes. */
function walk(line: string, depth: number, values: Map<string, string>, start: Scope, fills = false): Walked {
  const out: [Words, string][] = [];
  const [kept, bodies] = splitHeredocs(line);
  if (depth < MAX_DEPTH) {
    // An escaped ` or $( opens no substitution.
    const blanked = blankQuotes(kept)[0].replaceAll(/\\[\s\S]/gu, (pair) => ' '.repeat(pair.length));
    for (const found of blanked.matchAll(SUBSTITUTION)) {
      // Found on the blanked copy, which keeps the length, and read from kept so its quoted words stay.
      const [match, dollar] = found;
      const open = dollar === undefined ? 1 : 2;
      const at = found.index + open;
      // It runs from the folder the line has moved to by then, with a double quote still open there closed.
      const before = kept.slice(0, found.index);
      const openQuotes = blankQuotes(before)[1].filter((quote) => quote === '"').length;
      const upToHere = restoreHeredocs(before + '"'.repeat(openQuotes % 2), bodies);
      const from = walk(upToHere, MAX_DEPTH, new Map(values), start).scope;
      const known = fills ? new Map(values) : values;
      if (fills) walk(upToHere + UNFINISHED, MAX_DEPTH, known, start);
      out.push(...walk(restoreHeredocs(kept.slice(at, at + match.length - open - 1), bodies), depth + 1, known, from, fills).commands);
    }
  }
  const parents: Scope[] = [];
  let scope = start;
  // A backtick substitution's commands also come back as words of this line, so a cd between backticks moves nothing.
  let inBackticks = false;
  for (const part of parts(kept)) {
    // A cd replaces scope rather than changing it, so the subshell can start from the same one.
    if (part === '(') {
      parents.push(scope);
      continue;
    }
    if (part === ')') {
      scope = parents.pop() ?? scope;
      continue;
    }
    const words: Words = [];
    for (const word of part.map((w) => w.replaceAll(VARIABLE, (m, name: string) => values.get(name) ?? m))) {
      const marker = HEREDOC_WORD.exec(word);
      if (marker) words.push('<<', bodies[Number(marker[1])] ?? '');
      else words.push(word.replaceAll(HEREDOC_MARKER, (_m, n: string) => `<< ${bodies[Number(n)] ?? ''}`));
    }
    const ticked = inBackticks;
    if (part.join(' ').split('`').length % 2 === 0) inBackticks = !inBackticks;
    if (DECLARATIONS.has(words[0])) {
      for (const word of words.slice(1)) remember(word, values);
      continue;
    }
    if (words.every((word) => remember(word, values))) continue;
    const j = commandIndex(words, new Set([...SHELLS, 'eval']));
    const name = path.basename(words[j] ?? '');
    if (depth < MAX_DEPTH && name === 'eval') {
      // eval runs in this shell, so a cd in it moves the commands after it too, unless it sits between backticks.
      const evaluated = walk(words.slice(j + 1).join(' '), depth + 1, values, scope, fills);
      out.push(...evaluated.commands);
      if (!ticked) scope = evaluated.scope;
      continue;
    }
    if (depth < MAX_DEPTH && SHELLS.has(name)) {
      const k = words.findIndex((w, n) => n > j && (SHELL_CODE_OPTION.test(w) || w === '<<' || HERE_STRING.test(w)));
      const code = k < 0 ? undefined : bodyText(words, k) ?? words[k + 1];
      if (code !== undefined) {
        out.push(...walk(code, depth + 1, values, scope, fills).commands);
        continue;
      }
    }
    out.push([words, scope.cwd]);
    const cd = cdIndex(words);
    if (cd >= 0 && !ticked) scope = { cwd: cdTarget(words.slice(cd + 1), scope), previous: scope.cwd };
  }
  return { commands: out, scope };
}

/** The text of the heredoc or here-string whose operator the word at k is, which a here-string's word can hold itself. */
export function bodyText(words: Words, k: number): string | undefined {
  if (words[k] === '<<') return words[k + 1];
  const here = HERE_STRING.exec(String(words[k]));
  return here ? here[1] ?? words[k + 1] : undefined;
}

/** Records NAME=value in values when the word is one, and says whether it was. */
function remember(word: string, values: Map<string, string>): boolean {
  if (!ASSIGNMENT.test(word)) return false;
  const at = word.indexOf('=');
  if (!word.endsWith(UNFINISHED)) values.set(word.slice(0, at), word.slice(at + 1));
  return true;
}

/** The code an interpreter runs from its -c or -e options or from a heredoc (the word after <<, from expanded). */
export const inlineCode = (args: Words): string =>
  args.flatMap((arg, k) => (['-c', '-e', '<<'].includes(arg) && k + 1 < args.length ? [String(args[k + 1])] : [])).join(' ');

/** A path a command names, as seen from the folder the command runs in, so ./m.txt and m.txt compare equal. */
export function fullPath(name: string, cwd: string): string {
  return path.resolve(cwd, name.replace(/^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/u, () => os.homedir()));
}

/** What opens a word that writes its output to a file, as in >f, 2>>f, >|f, &>f and >&f, and a word that only copies or
 * closes an output, as in 2>&1 and >&-. */
export const WRITES = /^(?:\d*|&)>>?[|&]?/u;
export const COPIES_OUTPUT = /^\d*>&(?:\d+|-)$/u;

/** The files a command writes: the targets of its redirections, and the files tee is given. */
export function writtenFiles(command: Words): string[] {
  const files = command.flatMap((word, i) => {
    const redirect = COPIES_OUTPUT.test(word) ? null : WRITES.exec(word);
    const file = redirect === null ? undefined : word.slice(redirect[0].length) || command[i + 1];
    return file === undefined ? [] : [file];
  });
  if (path.basename(String(command[0])) === 'tee') files.push(...command.slice(1).filter((w) => !w.startsWith('-')));
  return files;
}

/** Each command of a line but its cds, as expanded() reads them, with the folder it runs in from start. A cd moves the
 * commands after it in its own ( ), substitution, shell string or heredoc fed to a shell, and none after that closes.
 * A variable in a substitution stays $NAME, which a hook takes as unknown, since a value read from the line can be out of
 * date by then (T=a; if true; then T=b; fi). With fills it holds what the line gave it last. */
export const inFolders = (line: string, start: string, fills = false): Placed[] =>
  walk(line, 0, new Map(), { cwd: start, previous: start }, fills).commands.filter(([words]) => cdIndex(words) < 0);

/** A command of the line, with the folder it runs in. */
export type Placed = [words: Words, folder: string];
