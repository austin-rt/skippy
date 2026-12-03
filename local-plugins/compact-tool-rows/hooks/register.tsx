import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'
import type { Runs } from '../types'

// The runs opened with their ▸ button, by the run's first tool_use_id; the newest 500 are kept.
const open = atom({ plugin: 'compact-tool-rows', key: 'open' } as const, [], { shape: 'open-1' })
// Each run of the main loop's tool calls with no text from the model between them, in order; the newest 300 are kept.
const runs = atom({ plugin: 'compact-tool-rows', key: 'runs' } as const, [], { shape: 'runs-1' })

const WIDTH = 100
const VERBS: Record<string, [string, string, string]> = {
  Bash: ['ran', 'command', 'commands'],
  Read: ['read', 'file', 'files'],
  Edit: ['edited', 'file', 'files'],
  Write: ['wrote', 'file', 'files'],
  Grep: ['searched', 'pattern', 'patterns'],
  Glob: ['listed', 'pattern', 'patterns'],
  SendMessage: ['sent', 'message', 'messages'],
  Agent: ['ran', 'agent', 'agents'],
}

// One line naming what a call did: a command's first line, a file's path, a search's pattern.
export function summary(tool: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>
  const pick = [i.command, i.file_path, i.path, i.pattern, i.url, i.query, i.description, i.prompt]
    .find(v => typeof v === 'string' && v.trim() !== '') as string | undefined
  const text = ((pick ?? JSON.stringify(input ?? '')).split('\n')[0] ?? '').trim()
  const line = `${tool} ${text}`
  return line.length > WIDTH ? `${line.slice(0, WIDTH - 1)}…` : line
}

// "Ran 3 commands, read 1 file, 2 other calls", in the order each kind first appears.
export function count(tools: string[]): string {
  const n = new Map<string, number>()
  for (const t of tools) {
    const k = VERBS[t] ? t : 'other'
    n.set(k, (n.get(k) ?? 0) + 1)
  }
  const parts = [...n].map(([k, c]) => {
    const v = VERBS[k]
    return v ? `${v[0]} ${c} ${c === 1 ? v[1] : v[2]}` : `${c} other ${c === 1 ? 'call' : 'calls'}`
  })
  const line = parts.join(', ')
  return line.charAt(0).toUpperCase() + line.slice(1)
}

// A call joins the current run unless the model wrote text since the last call or a new turn began.
export function place(list: Runs, id: string, startsRun: boolean): Runs {
  const last = list[list.length - 1]
  if (startsRun || !last) return [...list, [id]].slice(-300)
  return [...list.slice(0, -1), [...last, id]]
}

// A call keeps its full row while it runs, when it failed, and in the ctrl+o view.
export function folds(p: { isRunning: boolean; isErrored: boolean; isExpanded?: boolean }): boolean {
  return !p.isRunning && !p.isErrored && p.isExpanded !== true
}

const tools = new Map<string, string>()
let startsRun = true

export const register: Register = on => {
  on('turn.step', async function* ($, e, next) {
    if (e.agentId) return yield* next(e)
    if (e.index === 0) startsRun = true
    for await (const c of next(e)) {
      if (c.kind === 'text') startsRun = true
      yield c
    }
  })

  on('tool.call', async ($, e, next) => {
    const id = e.tool_use_id
    if (!e.agentId && id) {
      tools.set(id, e.tool)
      const fresh = startsRun
      startsRun = false
      await update($, runs, list => place(list, id, fresh))
    }
    return next(e)
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || !folds(e.props)) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const id = e.props.tool_use_id
    const run = (await read($, runs)).find(r => r.includes(id))
    const head = run?.[0] ?? id
    const isOpen = (await read($, open)).includes(head)
    const flip = () => update($, open, list => (list.includes(head) ? list.filter(x => x !== head) : [...list, head].slice(-500)))
    if (head !== id) return isOpen ? next(e) : <Box />
    if (isOpen) {
      return (
        <Box flexDirection="column">
          <Button key={`fold:${id}`} label="▾ fold" plain dimColor onPress={flip} />
          {await next(e)}
        </Box>
      )
    }
    const line = run && run.length > 1 ? count(run.map(x => tools.get(x) ?? 'other')) : summary(e.props.tool, e.props.input)
    return (
      <Box flexDirection="row" gap={1}>
        <Button key={`open:${id}`} label="▸" plain dimColor onPress={flip} />
        <Text dimColor wrap="truncate">{line}</Text>
      </Box>
    )
  })

  // A folded call's result draws nothing; an opened one, a failed one and the ctrl+o view draw it as before.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isErrored || e.props.isExpanded === true) return next(e)
    const id = e.props.tool_use_id
    const head = (await read($, runs)).find(r => r.includes(id))?.[0] ?? id
    if ((await read($, open)).includes(head)) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  // The engine's "Read N files" line hides inside a folded run, unless it holds the run's first call.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isExpanded || e.props.isActive) return next(e)
    const ids = e.props.calls.map(c => c.tool_use_id ?? '')
    const run = (await read($, runs)).find(r => ids.some(x => r.includes(x)))
    if (!run || ids.includes(run[0] ?? '')) return next(e)
    if ((await read($, open)).includes(run[0] ?? '')) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
