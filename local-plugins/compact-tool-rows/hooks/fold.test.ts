import { expect, test } from 'claude-code/testing'
import { count, folds, place, summary } from './register'

test('a command folds to its first line', async () => {
  expect(summary('Bash', { command: 'git status\ngit log' })).toBe('Bash git status')
})

test('a file call folds to its path', async () => {
  expect(summary('Read', { file_path: '/a/b.ts' })).toBe('Read /a/b.ts')
})

test('a long line is cut with an ellipsis at 100 characters', async () => {
  const line = summary('Bash', { command: 'x'.repeat(200) })
  expect(line.length).toBe(100)
  expect(line.endsWith('…')).toBe(true)
})

test('a finished call folds', async () => {
  expect(folds({ isRunning: false, isErrored: false })).toBe(true)
})

test('a running call keeps its full row', async () => {
  expect(folds({ isRunning: true, isErrored: false })).toBe(false)
})

test('a failed call keeps its full row', async () => {
  expect(folds({ isRunning: false, isErrored: true })).toBe(false)
})

test('the ctrl+o view keeps every row full', async () => {
  expect(folds({ isRunning: false, isErrored: false, isExpanded: true })).toBe(false)
})

test('a run counts each kind of call in the order it first appears', async () => {
  expect(count(['Bash', 'Bash', 'Read', 'Bash'])).toBe('Ran 3 commands, read 1 file')
})

test('a tool with no verb counts as other calls', async () => {
  expect(count(['Bash', 'mcp__x__y'])).toBe('Ran 1 command, 1 other call')
})

test('a call joins the last run', async () => {
  expect(place([['a']], 'b', false)).toEqual([['a', 'b']])
})

test('a call after text starts a new run', async () => {
  expect(place([['a']], 'b', true)).toEqual([['a'], ['b']])
})
