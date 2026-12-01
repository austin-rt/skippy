// PreToolUse gate: an agent's commit is a Conventional Commit. It checks the first line the
// way commitlint's config-conventional does, and a repository's commitlint.config.ts adds its scope-enum.
//
// It reads a Bash git commit's -m and --message text, its -F or --file file, and a heredoc fed to -F - or read by
// -m "$(cat <<'EOF' ...)", and a message file a bare cat writes from a heredoc earlier in the line. A commit that
// writes no new message runs: no -m or -F, or -C, -c, --fixup or --squash. A message it cannot read is refused: from
// another pipe or redirect, a process substitution, a file the line writes some other way, or a variable or
// substitution the line does not set. In a repository the settings leave out (repositories) it gives
// no decision.
import fs from 'node:fs';
import path from 'node:path';
import { fileText } from './no-coauthor.ts';
import { commitOf } from './outgoing.ts';
import { commandIndex, COMMIT_ATTACHED_LETTERS, COMMIT_VALUE_LETTERS, fullPath, inFolders, type Words } from './shell-words.ts';
import { commandTargets, git, WORK_ORIGIN } from './typescript-only.ts';
import { output, root, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

// config-conventional's type-enum and header-max-length (@commitlint/config-conventional).
export const TYPES = ['build', 'chore', 'ci', 'docs', 'feat', 'fix', 'perf', 'refactor', 'revert', 'style', 'test'];
const HEADER_MAX = 100;
// conventional-changelog-conventionalcommits' headerPattern: the type, the scope and the subject.
const HEADER = /^(\w*)(?:\((.*)\))?!?: (.*)$/u;
// The merges, reverts and fixups commitlint leaves unchecked by default (@commitlint/is-ignored, defaults), tested on
// the first line only, where commitlint lets a Merge line anywhere in the message through. Its release version ignore
// is left out, so a bare version number is refused here.
const IGNORED = [
  /^((Merge pull request)|(Merge (.*?) into (.*?)|(Merge branch (.*?)))(?:\r?\n)*$)/mu,
  /^(Merge tag (.*?))(?:\r?\n)*$/mu,
  /^(R|r)evert (.*)/u,
  /^(R|r)eapply (.*)/u,
  /^(amend|fixup|squash)!/u,
  /^(Merged (.*?)(in|into) (.*)|Merged PR (.*): (.*))/u,
  /^Merge remote-tracking branch(\s*)(.*)/u,
  /^Automatic merge(.*)/u,
  /^Auto-merged (.*?) into (.*)/u,
];
// commitlint's subject-case looks only at a subject that starts with a cased letter.
const CASED_START = /^[\p{Ll}\p{Lu}\p{Lt}]/iu;
// scope-enum splits a scope at these (@commitlint/rules, scope-enum).
const SCOPE_DELIMITER = /\/|\\|, ?/u;
// A scope-enum rule in a commitlint config: its severity, then 'always' and the list or the name of a list.
const SCOPE_ENUM = /['"]scope-enum['"]\s*:\s*\[([^,\]]*),\s*['"]always['"]\s*,\s*(\[[^\]]*\]|[A-Za-z_]\w*)/u;
const DISABLED = /^\s*(?:0|RuleConfigSeverity\.Disabled)\s*$/u;
const QUOTED_STRING = /['"]([^'"]*)['"]/gu;
// git's own space at a line's end, which its whitespace cleanup removes.
const LINE_END_SPACE = /[ \t\r]+$/gmu;
// -m "$(cat <<'EOF' ...)" as shell-words gives it: the heredoc's body in the substitution.
const CAT_HEREDOC = /^\$\(\s*cat\s+<< ([\s\S]*)\)$/u;
// git commit's long options that take the next word as their value when no = joins one (git help commit).
const LONG_VALUE = new Set(['--message', '--file', '--reuse-message', '--reedit-message', '--fixup', '--squash', '--author',
  '--date', '--template', '--cleanup', '--trailer', '--pathspec-from-file']);
const SHORT_NAMES = new Map([['m', '--message'], ['F', '--file'], ['C', '--reuse-message'], ['c', '--reedit-message']]);
// The first letter of a cluster of short options that takes a value.
const VALUE_LETTER = new RegExp(`[${COMMIT_VALUE_LETTERS}${COMMIT_ATTACHED_LETTERS}]`, 'u');
// Options that take the message from a commit that exists.
const REUSED = new Set(['--reuse-message', '--reedit-message', '--fixup', '--squash']);
// The -F names that read standard input.
const STDIN = /^(?:-|\/dev\/stdin|\/dev\/fd\/0)$/u;
// A > that writes a command's output to a file, with the file in the same word or, for a bare one, the next.
const OUTPUT = /^\d*>(?!>)/u;
const BARE_OUTPUT = /^\d*>$/u;
const GIT = new Set(['git']);
const REASON = (found: string[], scopes: string[]): string =>
  `skippy/hooks/conventional-commits.ts refused this commit: its message is not a Conventional Commit, as ${found.join(', and ')}. `
  + 'Its first line is `<type>(<scope>)!: <subject>`, such as `fix: correct the welcome text`. The type is one of '
  + `${TYPES.join(', ')}. `
  + (scopes.length > 0
    ? `This repository's commitlint.config.ts takes the scope ${scopes.join(', ')}, or several joined by commas, or none with no parentheses. `
    : 'The scope is optional. ')
  + 'A ! before the colon marks a breaking change. The subject starts with a lowercase letter and ends with no full '
  + `stop, and the first line holds at most ${String(HEADER_MAX)} characters. Make the commit again with the message fixed.`;
const UNREAD =
  'skippy/hooks/conventional-commits.ts refused this commit: it cannot read the message, which comes from a pipe or redirect, '
  + 'a process substitution, a file this line writes some other way than cat and a heredoc, or from a variable or substitution the line does not set, so '
  + 'it cannot check that it is a Conventional Commit. Give the message with -m and quoted text, with -F and a file that '
  + "exists, or with -F - or -m \"$(cat <<'EOF' ...)\" and a heredoc.";

/** The message as git keeps it from -m or -F: each line's trailing space removed, the blank lines at either end dropped
 * and runs of them made one (git help commit, --cleanup=whitespace). */
export const cleaned = (message: string): string =>
  message.replaceAll(LINE_END_SPACE, '').replace(/^\n+/u, '').replace(/\n+$/u, '').replaceAll(/\n{3,}/gu, '\n\n');

/** Whether commitlint's subject-case, set to never sentence, start, pascal or upper case, refuses the subject. Each of
 * those makes the first letter a capital, and the other three hold only where sentence case does. Its quote stripping
 * never reaches a first character that is a letter (@commitlint/ensure, case.js). */
function capitalised(subject: string): boolean {
  const first = subject.charAt(0);
  return CASED_START.test(subject) && first.toUpperCase() === first;
}

/** Whether every part of the scope, or the scope whole, is one the repository takes. */
const allowed = (scope: string, scopes: string[]): boolean =>
  scopes.includes(scope) || scope.split(SCOPE_DELIMITER).every((part) => scopes.includes(part));

/** What a cleaned message breaks of config-conventional's rules and the repository's scopes, none when commitlint
 * leaves it unchecked. */
export function problems(message: string, scopes: string[]): string[] {
  const header = message.replace(/\n.*/su, '');
  if (IGNORED.some((pattern) => pattern.test(header))) return [];
  const found: string[] = [];
  const parsed = HEADER.exec(header);
  const [, type = '', scope = '', subject = ''] = parsed ?? [];
  if (type === '') found.push('its first line does not read <type>: <subject>');
  else if (!TYPES.includes(type)) found.push(`its type ${type} is not one of the types below`);
  if (scope !== '' && scopes.length > 0 && !allowed(scope, scopes)) found.push(`its scope ${scope} is not one this repository takes`);
  if (parsed !== null && subject === '') found.push('its subject is empty');
  if (capitalised(subject)) found.push('its subject starts with a capital letter');
  if (header.endsWith('.') && !header.endsWith('...')) found.push('its first line ends with a full stop');
  if (header.length > HEADER_MAX) found.push(`its first line is ${String(header.length)} characters long`);
  if (header !== header.trim()) found.push('its first line starts with a space');
  return found;
}

/** The scopes a repository's commitlint.config.ts allows, none when it sets no scope-enum. */
export function configScopes(top: string): string[] {
  const file = path.join(top, 'commitlint.config.ts');
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return [];
  const source = fs.readFileSync(file, 'utf8');
  const [, severity = '', list = ''] = SCOPE_ENUM.exec(source) ?? [];
  if (list === '' || DISABLED.test(severity)) return [];
  const named = new RegExp(String.raw`\b(?:const|let|var)\s+${list}\b[^=]*=\s*(\[[^\]]*\])`, 'u');
  const array = list.startsWith('[') ? list : (named.exec(source)?.[1] ?? '');
  return [...array.matchAll(QUOTED_STRING)].map((match) => String(match[1]));
}

/** The scopes a commit in the folder is held to, or null when the settings leave its repository out. */
function repoScopes(folder: string): string[] | null {
  if (!listed(folder)) return null;
  return configScopes(git(folder, 'rev-parse', '--show-toplevel').stdout.trim());
}

/** Each option of a git commit's words that bears on its message, with its value, in order, up to --. */
function commitOptions(args: Words): [name: string, value: string][] {
  const found: [string, string][] = [];
  let skip = false;
  for (const [k, word] of args.entries()) {
    if (skip) {
      skip = false;
      continue;
    }
    if (word === '--') break;
    const next = args[k + 1] ?? '';
    // The word after << is the heredoc's body, never an option.
    if (word === '<<') skip = true;
    else if (word.startsWith('--')) {
      const at = word.indexOf('=');
      skip = at < 0 && LONG_VALUE.has(word);
      if (at >= 0) found.push([word.slice(0, at), word.slice(at + 1)]);
      else if (skip) found.push([word, next]);
    } else if (word.startsWith('-')) {
      const at = word.slice(1).search(VALUE_LETTER) + 1;
      const letter = word.charAt(at);
      if (at === 0 || COMMIT_ATTACHED_LETTERS.includes(letter)) continue;
      const attached = word.slice(at + 1);
      skip = attached === '';
      found.push([SHORT_NAMES.get(letter) ?? `-${letter}`, skip ? next : attached]);
    }
  }
  return found;
}

/** The body of the heredoc in a command's words, if it has one. */
function heredoc(words: Words): string | undefined {
  const at = words.indexOf('<<');
  return at < 0 ? undefined : words[at + 1];
}

/** Whether a command is cat with nothing but a heredoc and a > of its output, so what it writes is that heredoc's body.
 * A file operand, a >> that appends or any other command makes its output unknown here. */
function bareCat(words: Words): boolean {
  const rest = words.slice(1).filter((word, k, all) => {
    const previous = all[k - 1] ?? '';
    return !(word === '<<' || previous === '<<' || OUTPUT.test(word) || BARE_OUTPUT.test(previous));
  });
  return words[0] === 'cat' && rest.length === 0;
}

/** The message a bare cat's heredoc gives, or null when the command is not one. */
const catHeredoc = (words: Words): string | null => (bareCat(words) ? (heredoc(words) ?? null) : null);

/** The message a -F file gives: standard input's heredoc, a heredoc the line writes the file with, or the file. */
function fileMessage(file: string, options: Words, folder: string, before: [Words, string][]): string | null | undefined {
  if (STDIN.test(file)) return heredoc(options) ?? catHeredoc(before.at(-1)?.[0] ?? []);
  const full = fullPath(file, folder);
  const writer = before.findLast(([words, where]) => commandTargets(words, where).includes(full));
  if (writer !== undefined) return catHeredoc(writer[0]);
  const found = fs.statSync(full, { throwIfNoEntry: false });
  // A file that is not there fails the commit on its own. One that is no regular file, such as a process substitution's
  // pipe, cannot be read ahead of git.
  if (found === undefined) return file.startsWith('<') ? null : undefined;
  return found.isFile() ? fileText(full, folder) : null;
}

/** A git commit's new message, undefined when it writes none, or null when it comes from where this hook cannot read
 * it. before holds the commands ahead of it in the line, each with its folder. */
function commitMessage(options: Words, folder: string, before: [Words, string][]): string | null | undefined {
  const found = commitOptions(options);
  if (found.some(([name]) => REUSED.has(name))) return undefined;
  const file = found.findLast(([name]) => name === '--file');
  if (file !== undefined) return fileMessage(file[1], options, folder, before);
  const messages = found.filter(([name]) => name === '--message').map(([, value]) => CAT_HEREDOC.exec(value)?.[1] ?? value);
  const message = messages.join('\n\n');
  if (messages.length === 0) return undefined;
  // A message still led by $ is a substitution, a variable or $'...' that shell-words leaves unexpanded.
  return message.startsWith('$') ? null : message;
}

function verdict(message: string, scopes: string[]): PreToolUseOutput | null {
  const found = problems(cleaned(message), scopes);
  return found.length === 0 ? null : output('deny', REASON(found, scopes));
}

/** The decision on the first git commit in a shell line whose message breaks the format or cannot be read. */
function bashDecision(command: string, cwd: string): PreToolUseOutput | null {
  const before: [Words, string][] = [];
  for (const [words, folder] of inFolders(command, cwd)) {
    const at = commandIndex(words, GIT);
    const commit = path.basename(words[at] ?? '') === 'git' ? commitOf(words, at, folder) : null;
    const message = commit === null ? undefined : commitMessage(commit.options, commit.folder, before);
    before.push([words, folder]);
    if (commit === null || message === undefined) continue;
    const scopes = repoScopes(commit.folder);
    if (scopes === null) continue;
    const decision = message === null ? output('deny', UNREAD) : verdict(message, scopes);
    if (decision !== null) return decision;
  }
  return null;
}

export function decide(data: HookInput): PreToolUseOutput | null {
  const cwd = data.cwd ?? process.cwd();
  if (data.tool_name !== 'Bash' || root(cwd) === null) return null;
  return bashDecision(text(data.tool_input?.['command']), cwd);
}
