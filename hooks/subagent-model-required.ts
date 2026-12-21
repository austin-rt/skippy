// PreToolUse gate: every subagent launch names its model.
// Agent: denied without `model`, unless subagent_type is "fork" (forks inherit by design) or the agent's definition file
// sets `model:` in its frontmatter. An agent the plugin ships is read from the plugin's agents/<name>.md.
// Workflow: every agent() call in the script must pass `model` inline. Saved workflows run by name are allowed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { output, callRoot, text, type HookInput, type PreToolUseOutput } from './workspace.ts';

const GUIDE = 'Pick the least capable model that fits: haiku for lookups and file:line answers, sonnet for reading, ' +
  'summarizing and routine edits, opus or fable only for hard reasoning or design. Look-up-and-report with no analysis ' +
  'is always haiku or sonnet.';
export const HOOK = 'skippy/hooks/subagent-model-required.ts';
const MODEL_KEY = /model\s*:\s*/uy;
const AGENT_CALL = /\bagent\s*\(/uy;
// A character that makes agent or model part of a longer name.
const NAME_PART = /[\p{L}\p{N}_$]/u;
const FRONTMATTER = /^---\n([\s\S]*?)\n---/u;
const MODEL_LINE = /^model:\s*\S/mu;
// The most of a definition file read, in characters, enough for any frontmatter.
const DEFINITION_CHARACTERS = 4000;
const CALL_SHOWN = 80;
const QUOTES = `'"\``;

/** Where the agent's definition file lives: the plugin's agents/ for the ones it ships. */
const definitionFolders = (agentType: string, cwd: string): string[] =>
  (agentType.startsWith(`${settings.plugin}:`) ? [settings.agents] : [path.join(cwd, '.claude', 'agents'), path.join(os.homedir(), '.claude', 'agents')]);

export function definitionHasModel(agentType: string, cwd: string): boolean {
  const name = agentType.slice(agentType.lastIndexOf(':') + 1);
  const file = definitionFolders(agentType, cwd).map((d) => path.join(d, `${name}.md`))
    .find((p) => fs.statSync(p, { throwIfNoEntry: false })?.isFile());
  if (file === undefined) return false;
  // A CRLF reads as one line break, as Python's text mode reads it.
  const head = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n').slice(0, DEFINITION_CHARACTERS);
  const frontmatter = FRONTMATTER.exec(head)?.[1];
  return frontmatter !== undefined && MODEL_LINE.test(frontmatter);
}

/** The index just past the string that opens at i, or the end of src when it never closes. */
export function skipString(src: string, i: number): number {
  const quote = src.charAt(i);
  let j = i + 1;
  while (j < src.length) {
    if (src.charAt(j) === '\\') j += 2;
    else if (src.charAt(j) === quote) return j + 1;
    else j += 1;
  }
  return j;
}

/** The argument text of each agent(...) call outside strings and comments. */
export function agentCalls(src: string): string[] {
  const calls: string[] = [];
  let i = 0;
  while (i < src.length) {
    if (src.startsWith('//', i)) {
      const end = src.indexOf('\n', i);
      i = end < 0 ? src.length : end;
      continue;
    }
    if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (QUOTES.includes(src.charAt(i))) {
      i = skipString(src, i);
      continue;
    }
    AGENT_CALL.lastIndex = i;
    if (AGENT_CALL.test(src) && !NAME_PART.test(src.charAt(i - 1)) && src.charAt(i - 1) !== '.') {
      const start = AGENT_CALL.lastIndex;
      let depth = 1;
      let j = start;
      while (j < src.length && depth > 0) {
        const ch = src.charAt(j);
        if (QUOTES.includes(ch)) {
          j = skipString(src, j);
          continue;
        }
        if ('([{'.includes(ch)) depth += 1;
        else if (')]}'.includes(ch)) depth -= 1;
        j += 1;
      }
      calls.push(src.slice(start, j - 1));
      i = j;
      continue;
    }
    i += 1;
  }
  return calls;
}

/** Whether an agent() call's options set model to a value: not "", undefined or null. */
export function namesModel(call: string): boolean {
  let i = 0;
  while (i < call.length) {
    if (QUOTES.includes(call.charAt(i))) {
      i = skipString(call, i);
      continue;
    }
    MODEL_KEY.lastIndex = i;
    if (MODEL_KEY.test(call) && !NAME_PART.test(call.charAt(i - 1))) {
      const j = MODEL_KEY.lastIndex;
      if (QUOTES.includes(call.charAt(j)) && j < call.length) return call.slice(j + 1, skipString(call, j) - 1).trim() !== '';
      return !/^(?:undefined|null)\b/u.test(call.slice(j));
    }
    i += 1;
  }
  return false;
}

const homePath = (name: string): string => name.replace(/^~(?=$|\/)/u, os.homedir());

export function decide(data: HookInput): PreToolUseOutput | null {
  const tool = data.tool_name ?? '';
  const input = data.tool_input ?? {};
  const cwd = data.cwd ?? process.cwd();
  if (callRoot(data) === null) return null;
  if (tool === 'Agent') {
    const type = text(input['subagent_type']);
    if (text(input['model']) !== '' || type === 'fork' || (type !== '' && definitionHasModel(type, cwd))) return null;
    return output('deny', `${HOOK} denied the Agent call \`${text(input['description'])}\` (subagent_type ${type || 'none'}): ` +
      `it passes no \`model\`. ${GUIDE}`);
  }
  if (tool !== 'Workflow') return null;
  const scriptPath = text(input['scriptPath']);
  const src = text(input['script']) || (scriptPath === '' ? '' : fs.readFileSync(homePath(scriptPath), 'utf8'));
  const missing = agentCalls(src).filter((call) => !namesModel(call));
  if (missing.length === 0) return null;
  const calls = missing.map((call) => Array.from(call.trim().split(/\s+/u).join(' ')).slice(0, CALL_SHOWN).join('')).join(' | ');
  return output('deny', `${HOOK} denied this Workflow: ${String(missing.length)} agent() call(s) pass no \`model\` inline in ` +
    `their options object: \`${calls}\`. Add a model to every agent() call. ${GUIDE}`);
}
