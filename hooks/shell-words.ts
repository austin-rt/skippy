// Reads a shell line the way the TypeScript hooks beside it need: command by command, word by word. Not a hook itself.
// The same reading as shell_words.py, which the Python hooks use.
import os from 'node:os';
import path from 'node:path';

const OPERATORS = new Set(';&|()\n');
const WHITESPACE = new Set(' \t\r');
export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/u;
// Words that open a command position, so the command after one is the one a hook is after.
const KEYWORDS = new Set(['if', 'then', 'elif', 'else', 'while', 'until', 'do', '{']);
const opensCommand = (word: string): boolean => word === '!' || KEYWORDS.has(word);
// Words that run the command after them, with options of their own.
const RUNNERS = new Set<string | undefined>(['sudo', 'env', 'time', 'command', 'exec', 'nohup', 'timeout', 'xargs', 'nice']);
const SHELLS = new Set(['bash', 'sh', 'zsh']);
export const INTERPRETERS = new Set(['python', 'python3', 'node', 'ruby', 'perl']);
const DECLARATIONS = new Set<string | undefined>(['export', 'declare', 'local', 'readonly', 'typeset']);
// A shell's -c, or a cluster of its short options that ends in c (-lc, -ec), takes the code to run as the next word.
const SHELL_CODE_OPTION = /^-[a-zA-Z]*c$/u;
// $(...) with one level of parentheses inside, or `...`.
const SUBSTITUTION = /\$\(((?:[^()]|\([^()]*\))*)\)|`([^`]*)`/gu;
const MAX_DEPTH = 3;
const HEREDOC = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/uy;
const HEREDOC_MARKER = /<<HEREDOC(\d+)/gu;
const HEREDOC_WORD = /^<<HEREDOC(\d+)$/u;
const OPERATOR = /(?<!<)<<(?!<)/gu;
// A # that starts a word, which the line it sits on has blanked when quoted.
const COMMENT = /(?:^|(?<=[\s;&|()]))#/u;
const RESTORED_END = 'SKIPPY_HEREDOC_END';
const VARIABLE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/gu;
// A cd that starts a command, after an operator and the words opensCommand skips. inFolders keeps the ones outside ( )
// and $( ). One in backticks follows a ` or, after a ; inside them, reads twice in expanded(), so the counts differ.
const OPENERS = ['!', ...KEYWORDS].map((word) => word.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')).join('|');
const TOP_LEVEL_CD = new RegExp(String.raw`(?:^|[;&|\n])\s*(?:(?:${OPENERS})\s+)*cd(?=\s|$|[;&|])`, 'gu');

export type Words = string[];
type Quote = "'" | '"' | '$(';

const OPERATOR_TOKEN = /^[;&|()\n]+$/u;

/** The tokens of a line as POSIX shlex reads it with the operators as punctuation: quotes and backslashes removed, a run
 * of operator characters one token. Throws on an unclosed quote or a trailing backslash. */
function tokens(line: string): string[] {
  const out: string[] = [];
  // A word can be empty, as '' is, so whether one is open is kept apart from its text.
  let word = '';
  let open = false;
  let quote: "'" | '"' | null = null;
  const close = (): void => {
    if (open) out.push(word);
    word = '';
    open = false;
  };
  for (let i = 0; i < line.length; i += 1) {
    const c = line.charAt(i);
    if (quote === "'") {
      if (c === "'") quote = null;
      else word += c;
    } else if (quote === '"') {
      if (c === '"') quote = null;
      else if (c === '\\' && (line[i + 1] === '"' || line[i + 1] === '\\')) word += line.charAt(++i);
      else word += c;
    } else if (WHITESPACE.has(c)) {
      close();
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

/** Each command in a shell line as its list of words. An operator inside quotes stays part of its word. */
export function commands(line: string): Words[] {
  let parts: string[];
  try {
    parts = tokens(line);
  } catch {
    parts = line.split(/([;&|()\n])|\s+/u).filter((t): t is string => Boolean(t));
  }
  const out: Words[] = [];
  let current: Words = [];
  for (const token of parts) {
    if (OPERATOR_TOKEN.test(token)) {
      if (current.length) out.push(current);
      current = [];
    } else {
      current.push(token);
    }
  }
  if (current.length) out.push(current);
  return out;
}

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
      if (c === ')' && top === '$(') stack.pop();
      out += c;
    }
    i += 1;
  }
  return [out, stack];
}

/** The line without its comments and with each heredoc body replaced by a marker word <<HEREDOC<n>, and the bodies by n.
 * Only a << outside quotes opens a heredoc, and a # that starts a word outside quotes ends its line. */
export function splitHeredocs(line: string): [string, string[]] {
  const kept: string[] = [];
  const bodies: string[][] = [];
  let end: string | null = null;
  let body: string[] = [];
  let stack: Quote[] = [];
  for (let text of line.split('\n')) {
    if (end !== null) {
      if (text.trim() === end) end = null;
      else body.push(text);
      continue;
    }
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
      text = `${text.slice(0, found.index)} <<HEREDOC${String(bodies.length)} ${text.slice(found.index + found[0].length)}`;
      body = [];
      bodies.push(body);
    }
    [, stack] = blankQuotes(text, true, stack);
    kept.push(text);
  }
  return [kept.join('\n'), bodies.map((body) => body.join('\n'))];
}

/** The text with each <<HEREDOC<n> marker put back as a heredoc holding body n, so a command read again from it, such as
 * one inside a substitution, gets its body. */
export function restoreHeredocs(text: string, bodies: readonly string[]): string {
  const lines: string[] = [];
  for (const line of text.split('\n')) {
    const found = [...line.matchAll(HEREDOC_MARKER)].map((m) => Number(m[1]));
    lines.push(line.replaceAll(HEREDOC_MARKER, `<<'${RESTORED_END}'`));
    for (const n of found) lines.push(bodies[n] ?? '', RESTORED_END);
  }
  return lines.join('\n');
}

/** Each command of a line as its words, as the shell runs it: $NAME and ${NAME} hold what an earlier NAME=value in the
 * line gave them, on its own or after a declaration. The commands in a $(...) or backtick substitution outside single
 * quotes, an eval, a bash, sh or zsh -c string and a heredoc fed to a shell count as commands of the line. A heredoc fed
 * to anything else becomes the words << and its body, and is never read as commands. */
export function expanded(line: string, depth = 0, values = new Map<string, string>()): Words[] {
  const out: Words[] = [];
  const [kept, bodies] = splitHeredocs(line);
  if (depth < MAX_DEPTH) {
    const [blanked] = blankQuotes(kept);
    for (const found of blanked.matchAll(SUBSTITUTION)) {
      // Found on the blanked copy, which keeps the length, and read from kept so its quoted words stay.
      const [match, dollar] = found;
      const open = dollar === undefined ? 1 : 2;
      const start = found.index + open;
      out.push(...expanded(restoreHeredocs(kept.slice(start, start + match.length - open - 1), bodies), depth + 1, values));
    }
  }
  for (const raw of commands(kept)) {
    const words: Words = [];
    for (const word of raw.map((w) => w.replaceAll(VARIABLE, (m, name: string) => values.get(name) ?? m))) {
      const marker = HEREDOC_WORD.exec(word);
      if (marker) words.push('<<', bodies[Number(marker[1])] ?? '');
      else words.push(word.replaceAll(HEREDOC_MARKER, (_m, n: string) => `<< ${bodies[Number(n)] ?? ''}`));
    }
    if (DECLARATIONS.has(words[0])) {
      for (const word of words.slice(1)) remember(word, values);
      continue;
    }
    if (words.every((word) => remember(word, values))) continue;
    const j = commandIndex(words, new Set([...SHELLS, 'eval']));
    const name = path.basename(words[j] ?? '');
    if (depth < MAX_DEPTH && name === 'eval') {
      out.push(...expanded(words.slice(j + 1).join(' '), depth + 1, values));
      continue;
    }
    if (depth < MAX_DEPTH && SHELLS.has(name)) {
      const k = words.findIndex((w, n) => n > j && (SHELL_CODE_OPTION.test(w) || w === '<<'));
      const code = k < 0 ? undefined : words[k + 1];
      if (code !== undefined) {
        out.push(...expanded(code, depth + 1, values));
        continue;
      }
    }
    out.push(words);
  }
  return out;
}

/** Records NAME=value in values when the word is one, and says whether it was. */
function remember(word: string, values: Map<string, string>): boolean {
  if (!ASSIGNMENT.test(word)) return false;
  const at = word.indexOf('=');
  values.set(word.slice(0, at), word.slice(at + 1));
  return true;
}

/** The code an interpreter runs from its -c or -e options or from a heredoc (the word after <<, from expanded). */
export const inlineCode = (args: Words): string =>
  args.flatMap((arg, k) => (['-c', '-e', '<<'].includes(arg) && k + 1 < args.length ? [String(args[k + 1])] : [])).join(' ');

/** A path a command names, as seen from the folder the command runs in, so ./m.txt and m.txt compare equal. */
export function fullPath(name: string, cwd: string): string {
  const home = name === '~' || name.startsWith('~/') ? os.homedir() + name.slice(1) : name;
  return path.resolve(cwd, home);
}

const count = (text: string, part: string): number => text.split(part).length - 1;

/** Each command of a line but its cds, as expanded() reads them, with the folder it runs in. A cd in ( ), $( ),
 * backticks, a shell string or a heredoc moves only the commands it holds, which expanded() no longer tells apart, so a
 * line follows its cds only when each stands at its top level as written. cd - and cd -P name no folder this reading can
 * follow, so a line with one follows none. */
export function inFolders(line: string, start: string): [Words, string][] {
  const commands = expanded(line);
  const asWritten = blankQuotes(splitHeredocs(line)[0], true)[0];
  const topLevel = [...asWritten.matchAll(TOP_LEVEL_CD)].filter(({ index }) => {
    const before = asWritten.slice(0, index);
    return count(before, '(') === count(before, ')');
  }).length;
  const read = commands.map((words): [Words, string | null] => {
    // No runner skip as in commandIndex: in env touch cd a, the cd is an operand.
    const at = words.findIndex((word) => !opensCommand(word));
    return [words, words[at] === 'cd' ? (words[at + 1] ?? '~') : null];
  });
  const cds = read.map(([, folder]) => folder).filter((folder) => folder !== null);
  const followsCd = topLevel === cds.length && cds.every((folder) => !folder.startsWith('-'));
  const out: [Words, string][] = [];
  let cwd = start;
  for (const [words, folder] of read) {
    if (folder === null) out.push([words, cwd]);
    else if (followsCd) cwd = fullPath(folder, cwd);
  }
  return out;
}
