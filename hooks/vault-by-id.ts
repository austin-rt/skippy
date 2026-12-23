// PreToolUse guard: a credential comes out of the Bitwarden vault by the id the team's credentials file gives for its use. A vault search also
// matches an item's notes, addresses and username, and does not put the exact name first, so its first result is often
// another service's credential. This hook refuses a search and a read by name in a shell command and through the vault
// MCP servers. It refuses a search too in the code an interpreter runs, in a script a command, a file tool, a Codex
// patch or Serena's create_text_file writes, unless the file is prose or git tracks it in a listed repository and the
// text replaced already held a search, and in text cat, tee, echo or printf sends with a shell or code runner on its
// line. The one search it lets run prints only ids and names, for a use credentials.md has no row for. It guards
// against that mistake and is not a sandbox: Serena's edits to existing files, replace_content among them, are not
// covered, nor a spelling the shared word reader (shell-words.ts) does not follow.
import path from 'node:path';
import { blankQuotes, bodyText, BW_VALUE_OPTIONS, commandIndex, expanded, fullPath, inFolders, INTERPRETERS, positionals,
  restoreHeredocs, SHELLS, splitHeredocs, withoutRedirects, type Words } from './shell-words.ts';
import { commandTargets, git } from './typescript-only.ts';
import { covered, isObject, ITEM_OBJECTS, listed, output, patchFiles, scriptFile, serenaProject, settings, text, UUID,
  type HookInput, type PreToolUseOutput } from './workspace.ts';

// Files whose words are prose, never run.
const PROSE = /\.(?:md|txt)$|^\/dev\/null$/iu;
// Files where a # that starts a word starts a comment. Elsewhere, as in a TypeScript private method, it can start code.
const HASH_COMMENTS = /\.(?:sh|bash|zsh|py)$/iu;
const HASH_COMMENT_RUNNER = /^python[\d.]*$/u;
// Commands that write their own words.
const WORD_WRITERS = new Set(['echo', 'printf']);
// Commands whose text goes on to another command on the line when they have no target of their own.
const TEXT_WRITERS = new Set(['cat', 'tee', ...WORD_WRITERS]);
// A heredoc's or here-string's operator whose text is the next word.
const BARE_BODY = /^(?:<<|\d*<<<)$/u;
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
// The one listing form, as a whole command: after the line's start, ; & && || a newline, a case pattern's ), do, then
// or else, and before the end, ; & && || or a newline. More piping, a redirect, or a $( ) around it, is not the listing
// form.
const LISTING = new RegExp(String.raw`(?<=^|[;&\n)]|\|\||(?:^|[\s;&|])(?:do|then|else)\s)[ \t]*bw[ \t]+list[ \t]+items[ \t]+`
  + String.raw`--(?:search|url)(?:[ \t]+|=)${VALUE}(?:[ \t]+2>\/dev\/null)?[ \t]*\|\s*jq[ \t]+-r[ \t]+(?:'${FILTER}'|"${FILTER}")[ \t]*`
  + String.raw`(?=$|[;\n]|&(?!>)|\|\|)`, 'gu');
const FILE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit']);
const SERENA_CREATE = 'mcp__serena__create_text_file';
const VAULT_TOOL = /^mcp__(?:bitwarden(?:-\d+)?__|[\w-]+__bitwarden-)(list|get)$/u;

export const reason = (): string => 'skippy/hooks/vault-by-id.ts refused this call: it takes a credential from a vault search or by name. '
  + "A vault search also matches an item's notes, addresses and username, so its first result is often another service's "
  + 'credential. Take the item ' + settings.credentials + ' names for the use and environment, by its id: `bw get item <id>`. When no '
  + "row covers the use, list ids and names with `bw list items --search <service> | jq -r '.[]|[.id,.name]|@tsv'` as a whole "
  + 'command, with the session exported first (`export BW_SESSION=...` on its own line, not set on the listing\'s line or '
  + 'given with --session), read what an item is for from its names with '
  + "`bw get item <id> | jq '[.name, .login.uris[]?.uri, .fields[]?.name]'`, never its notes, which can hold a credential, "
  + `and add its row to ${settings.credentials} in a pull request.`;

/** Whether the text ends with a ) that closes a $(, which ends a substitution and never a case pattern. A ) before a
 * line break or a ; ends the command before the listing, and LISTING leaves that break or ; at the text's end. */
function endsSubstitution(text: string): boolean {
  if (!text.endsWith(')')) return false;
  let depth = 0;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (text[i] === ')') depth += 1;
    else if (text[i] === '(' && --depth === 0) return text[i - 1] === '$';
  }
  return false;
}

/** The line with each listing form blanked to a no-op, where no substitution or quote holds it and no substitution's )
 * stands before it, as in BW_SESSION=$(cat f) before the listing. */
const withoutListings = (line: string): string =>
  line.replaceAll(LISTING, (match, at: number) => {
    const [before, open] = blankQuotes(line.slice(0, at));
    return open.length > 0 || before.split('`').length % 2 === 0 || endsSubstitution(before) ? match : ' :';
  });

/** The positional words after bw, its options, their values and its redirects left out. */
function bwWords(command: Words): Words | null {
  const words = withoutRedirects(command);
  const at = commandIndex(words, new Set(['bw']));
  if (path.basename(words[at] ?? '') !== 'bw') return null;
  return positionals(words.slice(at + 1), BW_VALUE_OPTIONS);
}

/** Whether code holds a vault search, as CODE_WORD reads it. */
function codeSearch(code: string): boolean {
  const words = code.replaceAll(/\\[nt]/gu, ' ').match(CODE_WORD) ?? [];
  const within = (from: number, reach: number, word: string): number =>
    words.slice(from + 1, from + 1 + reach).indexOf(word) + from + 1;
  return words.some((word, at) => {
    if (word !== 'bw') return false;
    const list = within(at, LIST_REACH, 'list');
    return list > at && within(list, ITEMS_REACH, 'items') > list;
  });
}

/** What a command writes from its own line: each heredoc's or here-string's body, and the words echo or printf print. */
function writtenText(words: Words): string {
  const bodies = words.map((_word, k) => bodyText(words, k)).filter((body) => body !== undefined);
  const at = commandIndex(words, WORD_WRITERS);
  if (WORD_WRITERS.has(path.basename(words[at] ?? ''))) bodies.push(words.slice(at + 1).join(' '));
  return bodies.join('\n');
}

/** Whether one command searches the vault or reads an item by name, itself or in code it runs. */
function commandRefused(words: Words): boolean {
  const [verb, object, term] = bwWords(words) ?? [];
  if (verb === 'list' && object === 'items') return true;
  // A term still holding a $ is a variable the hook cannot read, and is left to run.
  if (verb === 'get' && ITEM_OBJECTS.has(String(object)) && term !== undefined && !UUID.test(term) && !term.includes('$')) return true;
  const at = commandIndex(words, CODE_RUNNERS);
  const runner = path.basename(words[at] ?? '');
  return (CODE_RUNNERS.has(runner) || VERSIONED.test(runner)) && codeSearch(words.slice(at + 1).join(' '));
}

/** The shell or code runner a command is, which may run text another command on the line gives it, or ''. */
function codeRunner(words: Words): string {
  const name = path.basename(words[commandIndex(words, new Set([...SHELLS, ...CODE_RUNNERS]))] ?? '');
  return SHELLS.has(name) || CODE_RUNNERS.has(name) || VERSIONED.test(name) ? name : '';
}

/** Whether text sent to a runner holds a search, read past # comments for a shell or Python, where # starts one. */
const runnerGetsSearch = (runner: string, written: string): boolean =>
  runner !== '' && holdsSearch(written, SHELLS.has(runner) || HASH_COMMENT_RUNNER.test(runner));

interface Written {
  words: Words;
  targets: string[];
  text: string;
}

/** Whether a command on the line writes a search to a script or to a program that may run it. A command with targets of
 * its own is judged by them. The text of cat, echo or printf with none, and tee's always, since tee also passes it on,
 * is judged by the line's other targets, and refused when any shell or code runner is on the line, whatever script or
 * options it is given. A shell given code with -c or a heredoc comes from the word reader as the commands in that code.
 * A heredoc's body is text, never a file. */
function lineWritesSearch(line: string, cwd: string): boolean {
  const commands: Written[] = inFolders(line, cwd).map(([words, folder]) => ({
    words,
    targets: commandTargets(words.filter((_word, k) => bodyText(words, k) === undefined && !BARE_BODY.test(String(words[k - 1]))), folder),
    text: writtenText(words),
  }));
  return commands.some(({ words, targets, text: written }) => {
    if (targets.some((file) => scriptRefused(file, written))) return true;
    const writer = path.basename(words[commandIndex(words, TEXT_WRITERS)] ?? '');
    if (!TEXT_WRITERS.has(writer) || (targets.length > 0 && writer !== 'tee')) return false;
    return commands.some((other) => other.targets.some((file) => scriptRefused(file, written))
      || runnerGetsSearch(codeRunner(other.words), written));
  });
}

/** Whether git tracks the file in a listed repository: a repository's reviewed scripts, and this hook's own source and tests, hold the words it refuses. */
function tracked(file: string): boolean {
  const folder = path.dirname(file);
  return git(folder, 'ls-files', '--error-unmatch', '--', path.basename(file)).status === 0 && listed(folder);
}

/** Whether code holds a search past its listing forms, and past its comments when # starts one there. */
const holdsSearch = (code: string, hashComments: boolean): boolean =>
  codeSearch(hashComments ? withoutListingsOrComments(code) : withoutListings(code));

/** Whether writing code into a file over the text it replaces is refused: the code holds a search, the file is not
 * prose, and it is not a file git tracks in a listed repository whose replaced text already held a search. A tracked
 * script was reviewed, the text a tool writes into it was not. With no replaced text given, the file's current content
 * is read last, through scriptFile, so an unreadable or oversized file counts as holding no search. */
function scriptRefused(file: string, code: string, replaced?: string): boolean {
  const hashComments = HASH_COMMENTS.test(file);
  if (PROSE.test(file) || !holdsSearch(code, hashComments)) return false;
  return !tracked(file) || !holdsSearch(replaced ?? scriptFile(file) ?? '', hashComments);
}

/** Whether a Write, Edit or MultiEdit is refused. Write replaces the file's content, each edit its old_string. */
function fileToolRefused(tool: string, file: string, input: Record<string, unknown>): boolean {
  if (tool === 'Write') return scriptRefused(file, text(input['content']));
  const edits = Array.isArray(input['edits']) ? input['edits'].filter(isObject) : [input];
  const joined = (key: string): string => edits.map((edit) => text(edit[key])).join('\n');
  return scriptRefused(file, joined('new_string'), joined('old_string'));
}

/** A command, script or heredoc body with each listing form blanked, read past its comments, which can end a listing's line
 * or hold a quote. */
function withoutListingsOrComments(command: string): string {
  const [kept, bodies] = splitHeredocs(command.replaceAll('\\\n', ''));
  return restoreHeredocs(withoutListings(kept), bodies.map(withoutListingsOrComments));
}

/** A command with its own comments dropped and each listing form blanked, and its heredoc bodies as written, since what a
 * body holds depends on the file it goes to. */
function withoutLineComments(command: string): string {
  const [kept, bodies] = splitHeredocs(command.replaceAll('\\\n', ''));
  return restoreHeredocs(withoutListings(kept), bodies);
}

function toolRefused(data: HookInput): boolean {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  const cwd = data.cwd ?? process.cwd();
  if (tool === 'Bash') {
    const command = text(input['command']);
    return expanded(withoutListingsOrComments(command)).some(commandRefused) || lineWritesSearch(withoutLineComments(command), cwd);
  }
  if (FILE_TOOLS.has(tool)) return fileToolRefused(tool, path.resolve(cwd, text(input['file_path'])), input);
  if (tool === 'apply_patch') return patchFiles(text(input['command']), cwd).some(({ file, added, removed }) => scriptRefused(file, added, removed));
  if (tool === SERENA_CREATE) {
    const project = serenaProject(data.session_id ?? '') ?? cwd;
    return scriptRefused(fullPath(text(input['relative_path']), project), text(input['content']));
  }
  const verb = VAULT_TOOL.exec(tool)?.[1];
  if (verb === 'list') return text(input['type']) === 'items';
  return verb === 'get' && ITEM_OBJECTS.has(text(input['object'])) && !UUID.test(text(input['id']));
}

export function decide(data: HookInput): PreToolUseOutput | null {
  if (!covered(data, false)) return null;
  return toolRefused(data) ? output('deny', reason()) : null;
}
