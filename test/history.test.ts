import { expect, test } from 'vitest'
import { commit, createHistory, redo, undo } from '../src/history.ts'

test('取り消しとやり直しで行き来し、描き足すとやり直しは消える', () => {
  const two = commit(commit(createHistory(''), 'a'), 'ab')
  expect(undo(two).present).toBe('a')
  expect(undo(undo(two)).present).toBe('')
  expect(redo(undo(two))).toEqual(two)
  expect(commit(undo(two), 'ac').future).toEqual([])
})

test('これ以上戻れない・進めないときは、何も変わらない', () => {
  const empty = createHistory('')
  expect(undo(empty)).toBe(empty)
  expect(redo(empty)).toBe(empty)
})
