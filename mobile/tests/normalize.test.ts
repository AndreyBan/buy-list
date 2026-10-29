import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { normalizeKey } from '../app/lib/normalize'
import { CATEGORIES, categoryIndex } from '../app/lib/categories'

const root = resolve(__dirname, '../..')
const cases: [string, string][] = JSON.parse(readFileSync(resolve(root, 'shared/normalize-cases.json'), 'utf8'))

test.each(cases)('normalizeKey(%j) === %j', (input, key) => {
  expect(normalizeKey(input)).toBe(key)
})

test('CATEGORIES matches the array literal in server/pb_hooks/lib/util.js', () => {
  const src = readFileSync(resolve(root, 'server/pb_hooks/lib/util.js'), 'utf8')
  const m = src.match(/const CATEGORIES = (\[[^\]]*\])/)
  expect(m).not.toBeNull()
  expect(CATEGORIES).toEqual(JSON.parse(m![1]))
})

test('categoryIndex maps known, null and unknown categories', () => {
  expect(categoryIndex('Овощи и фрукты')).toBe(0)
  expect(categoryIndex('Молочное и яйца')).toBe(1)
  expect(categoryIndex('Другое')).toBe(CATEGORIES.length - 1)
  expect(categoryIndex(null)).toBe(CATEGORIES.length - 1)
  expect(categoryIndex(undefined)).toBe(CATEGORIES.length - 1)
  expect(categoryIndex('')).toBe(CATEGORIES.length - 1)
  expect(categoryIndex('Что-то странное')).toBe(CATEGORIES.length - 1)
})
