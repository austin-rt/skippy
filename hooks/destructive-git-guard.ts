// PreToolUse guard: a force push is denied, and so is a commit or push that skips the repository's git hooks
// (--no-verify, a commit's -n, or core.hooksPath set for that command). git push --force-with-lease and every other git
// command run. It reads the line like a shell, command by command, so a force push behind another command is refused
// and a commit message that mentions one is not.
import path from 'node:path';
import { commandIndex, commands, type Words } from './shell-words.ts';
import { output, root, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

// git's global options that take the next word as their value, so that word is not the subcommand.
const VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env']);
// [^\n] where a regex elsewhere has `.`: a word can hold a carriage return, and only a newline ends it.
const FORCE = /^(?:--force(?:=[^\n]*)?|-[a-zA-Z]*f[a-zA-Z]*|\+[^\n]+)$/u;
const HOOKS_PATH = /^core\.hookspath=[^\n]*$/iu;
// git commit's short options that take a value, the rest of their word or the next one (git help commit).
const COMMIT_VALUE_LETTERS = 'mFCct';
// Short options whose value can only be attached, such as -uno and -S<keyid>.
const COMMIT_ATTACHED_LETTERS = 'uS';
const COMMIT_VALUE_OPTIONS = new Set(['--message', '--file', '--author', '--date', '--reuse-message', '--reedit-message',
  '--fixup', '--squash', '--template', '--cleanup', '--trailer', '--pathspec-from-file']);
export const FORCE_REASON = (quoted: string): string =>
  `skippy/hooks/destructive-git-guard.ts denied the force push \`${quoted}\`. Use git push --force-with-lease if history ` +
  'must change. If this is not a force push, fix the hook at its source, hooks/destructive-git-guard.ts in austin-rt/skippy.';
export const SKIP_REASON = (quoted: string): string =>
  `skippy/hooks/destructive-git-guard.ts denied \`${quoted}\`: it skips the repository's git hooks. Run it without that and ` +
  'fix what the hook reports. If it does not skip them, fix the hook at its source, hooks/destructive-git-guard.ts in austin-rt/skippy.';

interface GitCommand {
  words: Words;
  options: string[];
  subcommand: number;
}

// Each git command in the line: its words from git on, the global options before the subcommand, and the subcommand's
// place in those words.
function gitCommands(line: string): GitCommand[] {
  const found: GitCommand[] = [];
  for (const all of commands(line)) {
    const i = commandIndex(all, new Set(['git']));
    const git = all[i];
    if (git === undefined || path.basename(git) !== 'git') continue;
    const words = all.slice(i);
    let j = 1;
    for (const [k, word] of words.entries()) {
      if (k < j) continue;
      if (!word.startsWith('-')) break;
      j = k + (VALUE_OPTIONS.has(word) ? 2 : 1);
    }
    if (j < words.length) found.push({ words, options: words.slice(1, j), subcommand: j });
  }
  return found;
}

// Whether git commit's arguments hold --no-verify or -n, read past the values of the options that take one.
export function commitSkipsHooks(args: Words): boolean {
  let skip = false;
  for (const word of args) {
    if (skip) {
      skip = false;
      continue;
    }
    if (word === '--') return false;
    if (word === '--no-verify') return true;
    if (COMMIT_VALUE_OPTIONS.has(word)) {
      skip = true;
    } else if (word.startsWith('-') && !word.startsWith('--')) {
      for (let k = 1; k < word.length; k++) {
        const letter = word.charAt(k);
        if (letter === 'n') return true;
        if (COMMIT_VALUE_LETTERS.includes(letter)) {
          skip = k === word.length - 1;
          break;
        }
        if (COMMIT_ATTACHED_LETTERS.includes(letter)) break;
      }
    }
  }
  return false;
}

// The reason to deny the line's first git command that force pushes or skips the hooks, or null.
export function refusal(line: string): string | null {
  for (const { words, options, subcommand } of gitCommands(line)) {
    const name = words[subcommand];
    const args = words.slice(subcommand + 1);
    const quoted = words.join(' ');
    if (name === 'push' && args.some((w) => FORCE.test(w))) return FORCE_REASON(quoted);
    if ((name === 'commit' || name === 'push') && options.some((w) => HOOKS_PATH.test(w))) return SKIP_REASON(quoted);
    if ((name === 'push' && args.includes('--no-verify')) || (name === 'commit' && commitSkipsHooks(args))) return SKIP_REASON(quoted);
  }
  return null;
}

export function decide(data: HookInput): PreToolUseOutput | null {
  if (data.tool_name !== 'Bash' || root(data.cwd ?? process.cwd()) === null) return null;
  const reason = refusal(text(data.tool_input?.['command']));
  return reason === null ? null : output('deny', reason);
}
