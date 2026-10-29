import { expect, test } from 'vitest'
import { newId } from '../app/lib/ids'

test('newId is 15 chars [a-z0-9]', () => {
  for (let i = 0; i < 200; i++) expect(newId()).toMatch(/^[a-z0-9]{15}$/)
})

test('newId is unique across many calls', () => {
  const s = new Set(Array.from({ length: 1000 }, newId))
  expect(s.size).toBe(1000)
})
