import type { Register } from 'claude-code'

// A reply that is only "." means "nothing to report"; in the terminal it draws as nothing. The stored message is kept.
export const isDotReply = (text: string): boolean => text.trim() === '.'

export const register: Register = on => {
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || !isDotReply(e.props.text)) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
