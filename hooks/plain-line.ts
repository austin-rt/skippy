// Reads a shell line written in the plain forms bash and zsh both run alike, and answers nothing for a line that holds any
// other, so a hook can tell a line it reads whole from one it reads in part. Not a hook itself.
import type { Words } from './shell-words.ts';

/** Stands in a word for what the shell fills in that stays part of that word: inside double quotes, and a ~ that starts it. */
export const FILLED = '\u{E000}';
/** Stands for what the shell fills in outside them, which it may split into more words. */
export const LOOSE = '\u{E001}';

const BLANK = /(?:[ \t]|\\\n)+/uy;
const SEPARATOR = /&&|\|\||[;|]/uy;
// >! is an operator of zsh's own.
const REDIRECT = /(?:\d?>(?:\||>?&?)|&>>?)(?!!)/uy;
const HEREDOC = /<<(-?)[ \t]*(['"]?)([A-Za-z_]\w*)\2(?=[\s;&|)])/uy;
// No pattern, brace list or subshell. {owner} and @{u} have no comma, so the shell leaves them as they are.
const PLAIN = /(?:[^ \t\n'"\\$`;&|()<>*?[\]{}]|\{[A-Za-z]+\})+/uy;
const SINGLE = /'([^']*)'/uy;
const DOUBLE = /[^"\\$`]+/uy;
const ESCAPED = /\\(["\\$`])/uy;
const CONTINUED = /\\\n/uy;
// At a word's start the shell puts a folder in place of ~, and zsh a command's path in place of =.
const PATH_LEAD = /[~=]/uy;
// A backslash at a line's end that splits no word.
const LAST_IN_LINE = /(?:\\\n)+(?=[ \t\n]|$)/uy;
// A number or a {name} the shell may take as the file descriptor of a redirect, bash and zsh not the same ones.
const DESCRIPTOR = /\d+&?[<>]|\{[A-Za-z]+\}(?=[\s\\<>&;|)]|$)/uy;
const BACKSLASH = /\\/uy;
// zsh reads a [ after the name as a subscript, and "$name[@]" as several words. A name goes on past a backslash at a line's end.
const NAME = /\$(?:[A-Za-z_]\w*(?!\w)|\{[A-Za-z_]\w*\}|[?\d])(?!\[|\\\n)/uy;
const SUBSTITUTION = /\$\(/uy;
const BODY_LINE = /([^\n]*)(?:\n|$)/uy;
// What runs a command inside a heredoc whose end word is not quoted, or joins its lines.
const LIVE_BODY = /`|\\$|\$(?:[([]|\{(?![A-Za-z_]\w*\}))/u;

interface Heredoc {
  end: string;
  quoted: boolean;
  stripsTabs: boolean;
}

/** Ends the reading at the first thing in a line that is not one of the plain forms. */
class NotPlain extends Error {}

function read(line: string): Words[] {
  const commands: Words[] = [];
  const heredocs: Heredoc[] = [];
  let at = 0;

  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(line);
    if (found) at = pattern.lastIndex;
    return found;
  };

  const filled = (mark: string): string => {
    if (take(NAME)) return mark;
    // The next line break ends a heredoc's own command, so one waiting outside a substitution has no single reading.
    if (heredocs.length > 0 || !take(SUBSTITUTION)) throw new NotPlain();
    list(true);
    return mark;
  };

  const doubleQuoted = (): string => {
    let out = '';
    at += 1;
    while (line[at] !== '"') {
      if (line[at] === '$') out += filled(FILLED);
      else if (!take(CONTINUED)) {
        const found = take(DOUBLE) ?? take(ESCAPED) ?? take(BACKSLASH);
        if (!found) throw new NotPlain();
        out += found[1] ?? found[0];
      }
    }
    at += 1;
    return out;
  };

  const word = (): string => {
    if (take(DESCRIPTOR)) throw new NotPlain();
    const start = at;
    let out = take(PATH_LEAD) ? FILLED : '';
    // A # that starts a word opens a comment.
    while (line[start] !== '#') {
      const found = take(PLAIN) ?? take(SINGLE);
      if (found) out += found[1] ?? found[0];
      else if (line[at] === '"') out += doubleQuoted();
      else if (line[at] === '$') out += filled(LOOSE);
      else break;
    }
    take(LAST_IN_LINE);
    if (at === start || line[at] === '\\') throw new NotPlain();
    return out;
  };

  const skipBodies = (): void => {
    for (const { end, quoted, stripsTabs } of heredocs.splice(0)) {
      for (;;) {
        if (at >= line.length) throw new NotPlain();
        const text = String(take(BODY_LINE)?.[1]).replace(stripsTabs ? /^\t+/u : '', '');
        if (text === end) break;
        // Some shells also end the body at the end word with more after it, as in EOF).
        if (text.trimStart().startsWith(end) || (!quoted && LIVE_BODY.test(text))) throw new NotPlain();
      }
    }
  };

  const list = (nested: boolean): void => {
    let words: Words = [];
    let redirected = false;
    const close = (): void => {
      if (words.length > 0) commands.push(words);
      // zsh runs cat for a redirect with no command, so > f <<EOF writes the file there and only empties it in bash.
      else if (redirected) throw new NotPlain();
      words = [];
      redirected = false;
    };
    for (;;) {
      take(BLANK);
      const c = line[at];
      if (c === undefined || c === ')') {
        if (nested !== (c === ')') || heredocs.length > 0) throw new NotPlain();
        close();
        at += 1;
        return;
      }
      const heredoc = take(HEREDOC);
      if (heredoc) {
        heredocs.push({ end: String(heredoc[3]), quoted: heredoc[2] !== '', stripsTabs: heredoc[1] !== '' });
        redirected = true;
      } else if (take(SEPARATOR)) close();
      else if (c === '\n') {
        close();
        at += 1;
        skipBodies();
      } else if (take(REDIRECT)) {
        take(BLANK);
        word();
        redirected = true;
      } else words.push(word());
    }
  };

  list(false);
  return commands;
}

/** Each command of a line as its words, those of its substitutions among them, with the quotes and redirects left out and
 * FILLED or LOOSE for what the shell fills in. Null when the line holds anything but the plain forms: a pattern, a brace list,
 * a comment, a subshell, backticks, a file read with <, or a heredoc that runs a command. */
export function plainCommands(line: string): Words[] | null {
  try {
    return read(line);
  } catch {
    // NotPlain, or a line nested too deep to read, which is no more read than the rest.
    return null;
  }
}
