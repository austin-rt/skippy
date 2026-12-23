// PreToolUse guard: a credential comes out of the Bitwarden vault by the id the team's credentials file gives for its use. A vault search also
// matches an item's notes, addresses and username, and does not put the exact name first, so its first result is often
// another service's credential. This hook refuses a search whose answer a call could take a secret or an id from, and a
// read by name, in Bash, in the code an interpreter runs or a script a command or the Write tool writes, and through
// the vault MCP servers. The one search it lets run prints only ids and names, for a use credentials.md has no row for.
import fs from 'node:fs';
import path from 'node:path';
import { ASSIGNMENT, blankQuotes, commandIndex, expanded, INTERPRETERS, restoreHeredocs, splitHeredocs, SUBSTITUTION, writtenFiles,
  type Words } from './shell-words.ts';
import { covered, acmeRepository, output, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;
// The bw get objects that hand out an item's secret or what it is for.
export const ITEM_OBJECTS = new Set(['item', 'username', 'password', 'uri', 'totp', 'notes', 'exposed']);
// bw's options that take the next word as their value (bw --help, bw list --help, bw get --help).
const VALUE_OPTIONS = new Set(['--session', '--search', '--url', '--folderid', '--collectionid', '--organizationid', '--itemid',
  '--output']);
// Files whose words are prose, never run, and the devices that keep no file. Another fd can be a file.
const PROSE = /\.(?:md|txt)$|^\/dev\/(?:null|stdout|stderr|tty|fd\/(?:[0-2]|-))$/iu;
// Commands that write their own words.
const WORD_WRITERS = new Set(['echo', 'printf']);
// A search in code, read word by word, so quotes, brackets, commas, options and line breaks between the words do not
// hide it: bw, then list within LIST_REACH words, then items within ITEMS_REACH words. A written \n or \t is a break.
const CODE_WORD = /[\w.$-]+/gu;
const LIST_REACH = 8;
const ITEMS_REACH = 4;
// Programs that run code they are given, beside the shell word reader's interpreters.
const CODE_RUNNERS = new Set([...INTERPRETERS, 'bun', 'deno', 'awk', 'gawk', 'php', 'tsx']);
const VERSIONED = /^(?:python|node|ruby|perl|php)[\d.]+$/u;
// A search value that runs nothing: no $( ) or backtick inside double quotes. A bare value holds no space, so no command.
const VALUE = String.raw`(?:"(?:[^"\\$\x60]|\$(?!\())*"|'[^']*'|[^\s;&|'"<>()]+)`;
const FILTER = String.raw`\s*\.\[\]\s*\|\s*\[\s*\.id\s*,\s*\.name\s*\]\s*\|\s*@tsv\s*`;
// The one listing form, as a whole command: after the line's start, ; & && || a newline, do, then or else, and before
// the end, ; & && || or a newline. More piping, or a $( ) or ( ) around it, is not the listing form.
const LISTING = new RegExp(String.raw`(?<=^|[;&\n]|\|\||(?:^|[\s;&|])(?:do|then|else)\s)[ \t]*bw[ \t]+list[ \t]+items[ \t]+`
  + String.raw`--(?:search|url)(?:[ \t]+|=)${VALUE}(?:[ \t]+2>\/dev\/null)?[ \t]*\|\s*jq[ \t]+-r[ \t]+(?:'${FILTER}'|"${FILTER}")[ \t]*`
  + String.raw`(?=$|[;\n]|&(?!>)|\|\|)`, 'gu');
// A loop, condition, group or subshell whose output a pipe or a stdout redirect later in its command takes, and with it
// the listing's. done, fi, esac and } close one only where a command starts. Read with escapes, ${ } and $( ) blanked,
// so their } and ) close nothing. 2> and 2>&1 move stderr only.
const PIPED_COMPOUND = /(?:(?<=(?:^|[;&\n])[ \t]*)(?:(?:done|fi|esac)\b|\})|\))(?:[^;&|\n]|&(?=>))*?(?:\|(?!\|)|(?<![2<>])>(?!\/dev\/fd\/2\b))/u;
const PARAMETER = /\$\{[^}]*\}/gu;
const CASE = /(?:^|[\s;&|(])case\s/u;
const REDIRECT = /^(?:\d*|&)[<>]/u;
const REDIRECT_ALONE = /^(?:\d*|&)(?:[<>]|>>|<<<?)&?$/u;
const ESCAPED = /\\[\s\S]/gu;
// A file descriptor copied or closed, as in 2>&1, <& 0, >&"2" or 2>&'-', which the word reader would split at its &. A
// quote counts only as a pair around the target, so the closing quote of a string such as "make 2>&1" stays. A - that
// moves the fd stands outside the quotes: bash reads >&"1-" as a file named 1-.
const DUPLICATE = /(\d*[<>])&[ \t]*(["']?)(\d+|-)\2-?/gu;
// Any other <& or >&, as in >&"1-" or >&$fd: bash reads its word as a file, so it is a plain redirect to that file.
const TO_FILE = /([<>])&/gu;
// Words that open a command before its name.
const OPENERS = new Set(['!', 'if', 'then', 'elif', 'else', 'while', 'until', 'do', '{']);
const HEREDOC_START = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1/uy;
// What a # follows to start a comment: nothing, a blank or an operator, as bash reads one only at a word's start.
const COMMENT_START = /^$|[\s;&|()]$/u;
const VAULT_TOOL = /^mcp__(?:bitwarden(?:-\d+)?__|[\w-]+__bitwarden-)(list|get)$/u;

export const reason = (): string => 'skippy/hooks/vault-by-id.ts refused this call: it takes a credential from a vault search or by name. '
  + "A vault search also matches an item's notes, addresses and username, so its first result is often another service's "
  + 'credential. Take the item ' + settings.credentials + ' names for the use and environment, by its id: `bw get item <id>`. When no '
  + "row covers the use, list ids and names with `bw list items --search <service> | jq -r '.[]|[.id,.name]|@tsv'`, read "
  + 'what an item is for with `bw get notes <id>`, and add its row to credentials.md in a pull request.';

/** The line as bash reads it before it splits words: each backslash and newline removed, except in a comment, in a
 * heredoc's body, after an escaped backslash and, unless quoted is set, inside single quotes. A shell that runs a
 * single-quoted string, as bash -c does, joins the ones in it when it reads the string. */
export function joinContinuations(line: string, quoted = false): string {
  let out = '';
  let quote: string | null = null;
  let comment = false;
  const pending: string[] = [];
  for (let i = 0; i < line.length; i += 1) {
    const c = line.charAt(i);
    if (c === '\n' && quote === null) {
      comment = false;
      out += c;
      // Each heredoc opened on this line takes the lines after it, up to its delimiter, as they are.
      for (const end of pending.splice(0)) {
        let body: string | null = null;
        while (body?.replace(/^\t+/u, '') !== end && i < line.length) {
          const next = line.indexOf('\n', i + 1);
          const stop = next < 0 ? line.length : next;
          body = line.slice(i + 1, stop);
          out += line.slice(i + 1, stop + 1);
          i = stop;
        }
      }
    } else if (comment) {
      out += c;
    } else if (c === '\\' && (quote !== "'" || (quoted && line.charAt(i + 1) === '\n'))) {
      if (line.charAt(i + 1) !== '\n') out += line.slice(i, i + 2);
      i += 1;
    } else if (quote !== null) {
      if (c === quote) quote = null;
      out += c;
    } else if (c === "'" || c === '"') {
      quote = c;
      out += c;
    } else {
      comment = c === '#' && COMMENT_START.test(out.slice(-1));
      HEREDOC_START.lastIndex = i;
      const heredoc = c === '<' && line.charAt(i - 1) !== '<' && line.charAt(i + 2) !== '<' ? HEREDOC_START.exec(line) : null;
      if (heredoc === null) {
        out += c;
      } else {
        pending.push(String(heredoc[2]));
        out += heredoc[0];
        i += heredoc[0].length - 1;
      }
    }
  }
  return out;
}

/** The line with each listing form blanked to a no-op, where it is a whole command no substitution, subshell or quote
 * holds. A heredoc body or a comment holds no listing form. A group or loop whose output goes on is refused before. */
export function withoutListings(line: string): string {
  const [kept, bodies] = splitHeredocs(line);
  const blanked = kept.replaceAll(LISTING, (match, at: number) => {
    const [before, open] = blankQuotes(kept.slice(0, at));
    const unquoted = blankQuotes(before, true)[0];
    const depth = unquoted.split('(').length - unquoted.split(')').length;
    return open.length > 0 || depth > 0 || before.split('`').length % 2 === 0 ? match : ' :';
  });
  return restoreHeredocs(blanked, bodies);
}

/** Whether a loop, group or subshell of the line has its output piped on or redirected, or the line holds a case,
 * whose ) patterns the parenthesis count cannot follow. */
function compoundTakesOutput(line: string): boolean {
  const unquoted = blankQuotes(line, true)[0].replaceAll(ESCAPED, '  ');
  return PIPED_COMPOUND.test(unquoted.replaceAll(PARAMETER, ' ').replaceAll(SUBSTITUTION, ' ')) || CASE.test(unquoted);
}

/** The positional words after bw, its options and their values left out. */
function bwWords(command: Words): Words | null {
  // Code a shell runs from a string or heredoc keeps its continuations: each leaves a newline before the next word.
  const words = withoutRedirects(command).map((word) => word.replace(/^\n+/u, ''));
  const at = commandIndex(words, new Set(['bw']));
  if (path.basename(words[at] ?? '') !== 'bw') return null;
  const found: Words = [];
  const args = words.slice(at + 1);
  for (let i = 0; i < args.length; i += 1) {
    const word = String(args[i]);
    if (word === '--') return [...found, ...args.slice(i + 1)];
    if (word.startsWith('-')) {
      if (VALUE_OPTIONS.has(word)) i += 1;
    } else found.push(word);
  }
  return found;
}

/** A command's words without its redirects, which can stand anywhere in it, before its name too. */
const withoutRedirects = (words: Words): Words =>
  words.filter((word, k) => !REDIRECT.test(word) && !REDIRECT_ALONE.test(words[k - 1] ?? ''));

/** Whether code holds a vault search, as CODE_WORD reads it. */
export function codeSearch(code: string): boolean {
  const words = code.replaceAll(/\\[nt]/gu, ' ').match(CODE_WORD) ?? [];
  const within = (from: number, reach: number, word: string): number =>
    words.slice(from + 1, from + 1 + reach).indexOf(word) + from + 1;
  return words.some((word, at) => {
    if (word !== 'bw') return false;
    const list = within(at, LIST_REACH, 'list');
    return list > at && within(list, ITEMS_REACH, 'items') > list;
  });
}

/** Whether a bw get's term names an item by a literal that is not its id. A term still holding a $ is left to run. */
const byName = (term: string): boolean => !UUID.test(term) && !term.includes('$');

/** Whether one command of a line searches the vault or reads an item by name, itself, in code it runs, or in what it
 * writes to a file that is not prose. */
function commandRefused(words: Words): boolean {
  const [verb, object, term] = bwWords(words) ?? [];
  if (verb === 'list' && object === 'items') return true;
  if (verb === 'get' && object !== undefined && ITEM_OBJECTS.has(object) && term !== undefined && byName(term)) return true;
  const at = commandIndex(words, CODE_RUNNERS);
  const runner = path.basename(words[at] ?? '');
  // Every word after the interpreter, so -c, -e, --eval, -p, -Ic and a heredoc's body are all read.
  if ((CODE_RUNNERS.has(runner) || VERSIONED.test(runner)) && codeSearch(words.slice(at + 1).join(' '))) return true;
  return scriptTargets(words).some((file) => !PROSE.test(file)) && codeSearch(writtenText(words));
}

/** The files a command writes: writtenFiles', and the target of a 1> or 1>>. */
function scriptTargets(words: Words): string[] {
  const stdout = words.flatMap((word, k) => {
    const redirect = /^1>>?(.*)$/u.exec(word);
    if (redirect === null) return [];
    const attached = String(redirect[1]);
    return [attached === '' ? String(words[k + 1]) : attached];
  });
  return [...writtenFiles(words), ...stdout];
}

/** What a command writes from its own line: each heredoc's or here-string's body, and the words echo or printf print.
 * A quoted word can look like any of them, so all are read. */
function writtenText(words: Words): string {
  const bodies = words.flatMap((word, k) => {
    if (word === '<<' || word === '<<<') return [String(words[k + 1])];
    return word.startsWith('<<<') ? [word.slice('<<<'.length)] : [];
  });
  // Only redirects before the name: after it, a word such as '> x' is quoted text the command prints.
  const redirect = (k: number): boolean => REDIRECT.test(String(words[k])) || REDIRECT_ALONE.test(words[k - 1] ?? '');
  let name = 0;
  while (name < words.length && (redirect(name) || ASSIGNMENT.test(String(words[name])) || OPENERS.has(String(words[name])))) name += 1;
  const named = words.filter((_, k) => k >= name || !redirect(k));
  const at = commandIndex(named, WORD_WRITERS);
  if (WORD_WRITERS.has(path.basename(named[at] ?? ''))) bodies.push(named.slice(at + 1).join(' '));
  return bodies.join('\n');
}

/** The nearest folder of a path that exists, which git can run in. */
function existingFolder(file: string): string {
  let folder = path.dirname(file);
  while (!fs.existsSync(folder)) folder = path.dirname(folder);
  return folder;
}

function toolRefused(tool: string, input: Record<string, unknown>, cwd: string): boolean {
  if (tool === 'Bash') {
    const line = text(input['command']);
    return [false, true].some((quoted) => {
      const joined = joinContinuations(line, quoted).replaceAll(DUPLICATE, '$1/dev/fd/$3').replaceAll(TO_FILE, '$1');
      // A group or loop whose output goes on carries what its commands print, a search echoed into a script included.
      if (compoundTakesOutput(splitHeredocs(joined)[0]) && codeSearch(joined)) return true;
      return expanded(withoutListings(joined)).some(commandRefused);
    });
  }
  if (tool === 'Write') {
    const file = path.resolve(cwd, text(input['file_path']));
    return !PROSE.test(file) && codeSearch(text(input['content'])) && acmeRepository(existingFolder(file)) === null;
  }
  const verb = VAULT_TOOL.exec(tool)?.[1];
  if (verb === 'list') return text(input['type']) === 'items';
  return verb === 'get' && ITEM_OBJECTS.has(text(input['object'])) && !UUID.test(text(input['id']));
}

export function decide(data: HookInput): PreToolUseOutput | null {
  if (!covered(data, false)) return null;
  const refused = toolRefused(data.tool_name ?? '', data.tool_input ?? {}, data.cwd ?? process.cwd());
  return refused ? output('deny', reason()) : null;
}
