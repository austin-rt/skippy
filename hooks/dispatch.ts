// Runs a table of PreToolUse hooks in one process and gives their one answer. run.ts holds this package's table, and a
// setup with hooks of its own joins them to it.
import { output, settings, type HookInput, type PreToolUseOutput } from './lib.ts';

export type Decide = (data: HookInput) => PreToolUseOutput | null;

/** A hook, the tool names it reads, matched whole, and what it answers. */
export type Entry = [name: string, matcher: string, decide: Decide];

/** The matcher hooks.json registers for a table: every tool a hook in it reads. */
export const matcherOf = (hooks: Entry[]): string => [...new Set(hooks.map(([, matcher]) => matcher))].join('|');

const SEVERITY: Record<PreToolUseOutput['hookSpecificOutput']['permissionDecision'], number> = { deny: 3, ask: 2, allow: 1 };

export const wanted = (matcher: string, tool: string): boolean => new RegExp(`^(?:${matcher})$`).test(tool);

// The most severe decision of the hooks that take this tool, deny over ask over allow, the first such hook's reason
// winning, with every hook's context, as Claude Code shows each hook's context when it runs them apart. A hook that
// throws gives no decision, as it would in a process of its own, and the others still run. Where the settings are strict
// it refuses the call instead.
export function dispatch(data: HookInput, hooks: Entry[]): PreToolUseOutput | null {
  const tool = data.tool_name ?? '';
  const closing = settings.strict();
  let answer: PreToolUseOutput | null = null;
  const contexts: string[] = [];
  for (const [name, matcher, hook] of hooks) {
    if (!wanted(matcher, tool)) continue;
    let result: PreToolUseOutput | null;
    try {
      result = hook(data);
    } catch {
      if (closing === null) continue;
      result = output('deny', `The ${name} hook could not check this call, and here a call it could not check does not run. ${closing}`);
    }
    if (result === null) continue;
    const context = result.hookSpecificOutput.additionalContext;
    if (context !== undefined) contexts.push(context);
    if (answer === null || SEVERITY[result.hookSpecificOutput.permissionDecision] > SEVERITY[answer.hookSpecificOutput.permissionDecision]) answer = result;
  }
  if (answer === null) return null;
  let decision = answer.hookSpecificOutput;
  const reason = decision.permissionDecisionReason;
  // Under strict every refusal ends with the closing sentence, whichever hook gave it.
  if (decision.permissionDecision === 'deny' && closing !== null && !reason.endsWith(closing)) decision = { ...decision, permissionDecisionReason: `${reason} ${closing}` };
  if (contexts.length > 0) decision = { ...decision, additionalContext: contexts.join('\n\n') };
  return decision === answer.hookSpecificOutput ? answer : { hookSpecificOutput: decision };
}
