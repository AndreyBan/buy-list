import { expect, test } from 'vitest'
import { buildSections, type Item } from '../app/lib/view'

let n = 0
function item(p: Partial<Item>): Item {
  n++
  return {
    id: `id${n}`, group: 'g1', list: 'shopping', text: 'x', qty: '', category: '', done: false,
    done_by: '', done_at: '', created_by: 'u1', source: 'text', deleted: false,
    created: `2026-01-01 10:00:0${n % 10}.000Z`, updated: '2026-01-01 10:00:00.000Z', ...p,
  }
}

const milk = item({ text: 'молоко', category: 'Молочное и яйца', created: '2026-01-01 10:00:01.000Z' })
const bread = item({ text: 'хлеб', category: 'Хлеб и выпечка', created: '2026-01-01 10:00:02.000Z' })
const cheeseDone = item({ text: 'сыр', category: 'Молочное и яйца', done: true, created: '2026-01-01 10:00:00.000Z' })
const eggsNoCat = item({ text: 'яйца', category: '', created: '2026-01-01 10:00:03.000Z' })
const todoA = item({ text: 'позвонить', list: 'todo', created: '2026-01-01 10:00:04.000Z' })
const all = [milk, bread, cheeseDone, eggsNoCat, todoA]

test('shopping: sections by category order, done hidden', () => {
  const s = buildSections(all, 'shopping', { hideDone: true })
  expect(s.sections.map((x) => x.title)).toEqual(['Молочное и яйца', 'Хлеб и выпечка', 'Другое'])
  expect(s.sections[0].items).toEqual([milk])
  expect(s.hiddenDone).toBe(1)
  expect(s.undone).toBe(3)
})

test('shopping: hideDone=false keeps done item in place by created', () => {
  const s = buildSections(all, 'shopping', { hideDone: false })
  expect(s.sections.map((x) => x.title)).toEqual(['Молочное и яйца', 'Хлеб и выпечка', 'Другое'])
  expect(s.sections[0].items).toEqual([cheeseDone, milk])
  expect(s.hiddenDone).toBe(0)
  expect(s.undone).toBe(3)
})

test('shopping: unknown category lands in Другое', () => {
  const odd = item({ category: 'Неведомое', created: '2026-01-01 10:00:09.000Z' })
  const s = buildSections([odd, eggsNoCat], 'shopping', { hideDone: true })
  expect(s.sections.map((x) => x.title)).toEqual(['Другое'])
  expect(s.sections[0].items).toEqual([eggsNoCat, odd])
})

test('deleted items are excluded everywhere', () => {
  const gone = item({ category: 'Молочное и яйца', deleted: true })
  const goneDone = item({ category: 'Молочное и яйца', deleted: true, done: true })
  const s = buildSections([gone, goneDone], 'shopping', { hideDone: true })
  expect(s).toEqual({ sections: [], hiddenDone: 0, undone: 0 })
})

test('todo: single untitled section by created, other list ignored', () => {
  const todoB = item({ text: 'купить билеты', list: 'todo', created: '2026-01-01 10:00:00.500Z' })
  const todoDone = item({ list: 'todo', done: true })
  const s = buildSections([...all, todoB, todoDone], 'todo', { hideDone: true })
  expect(s.sections).toEqual([{ title: null, items: [todoB, todoA] }])
  expect(s.hiddenDone).toBe(1)
  expect(s.undone).toBe(2)
})

test('empty list yields no sections', () => {
  expect(buildSections([], 'todo', { hideDone: false })).toEqual({ sections: [], hiddenDone: 0, undone: 0 })
})
