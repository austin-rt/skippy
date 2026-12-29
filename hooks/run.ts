// PreToolUse: runs the hooks beside it in one node process, each on the tool names its matcher takes, so a tool call
// starts one process instead of one per hook.
import { decide as contextHandoff } from './context-handoff.ts';
import { decide as conventionalCommits } from './conventional-commits.ts';
import { decide as destructiveGitGuard } from './destructive-git-guard.ts';
import { dispatch, type Entry } from './dispatch.ts';
import { runHook, turnedOn } from './lib.ts';
import { decide as noCoauthor } from './no-coauthor.ts';
import { decide as noSecrets } from './no-secrets.ts';
import { decide as parallelProdCalls } from './parallel-prod-calls.ts';
import { decide as prGate } from './pr-gate.ts';
import { decide as repoRules } from './repo-rules.ts';
import { decide as rerunGate } from './rerun-gate.ts';
import { decide as subagentModelRequired } from './subagent-model-required.ts';
import { decide as typescriptOnly } from './typescript-only.ts';
import { decide as vaultById } from './vault-by-id.ts';
import { decide as writingStyle } from './writing-style.ts';

const OUTGOING = 'Bash|mcp__github__.*';

// Each hook and the tool names it reads, matched whole. hooks/hooks.json registers run.ts on every tool.
export const HOOKS: Entry[] = [
  // First, so their reason is the one shown when another hook denies the same call: the agent acts on the ask for the
  // handoff and the rules in it.
  ['context-handoff', '.*', contextHandoff],
  ['repo-rules', '.*', repoRules],
  ['typescript-only', 'Write|Edit|MultiEdit|Bash|apply_patch|mcp__serena__(?:activate_project|create_text_file)', typescriptOnly],
  ['no-secrets', OUTGOING, noSecrets],
  ['writing-style', OUTGOING, writingStyle],
  ['vault-by-id', 'Bash|Write|Edit|MultiEdit|apply_patch|mcp__serena__create_text_file|mcp__bitwarden(?:-\\d+)?__(?:list|get)', vaultById],
  ['pr-gate', 'Bash|mcp__github__(?:create|update)_pull_request', prGate],
  ['destructive-git-guard', 'Bash', destructiveGitGuard],
  ['parallel-prod-calls', 'Bash', parallelProdCalls],
  ['rerun-gate', 'Bash', rerunGate],
  ['no-coauthor', 'Bash|mcp__github__.*', noCoauthor],
  ['conventional-commits', 'Bash', conventionalCommits],
  ['subagent-model-required', 'Agent|Workflow', subagentModelRequired],
];

/** The hooks that run under the settings. */
export const active = (hooks = HOOKS): Entry[] => hooks.filter(([name]) => turnedOn(name));

if (import.meta.main) runHook((data) => dispatch(data, active()));
