import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ItemList from '../app/components/ItemList.vue'
import type { Item } from '../app/lib/view'

const mk = (id: string, text: string, category: string, extra: Partial<Item> = {}): Item => ({
  id, group: 'g', list: 'shopping', text, qty: '', category, done: false, done_by: '', done_at: '',
  created_by: 'u1', source: 'text', deleted: false, created: `2026-10-29 10:00:0${id}.000Z`, updated: '', ...extra,
})

const items = [
  mk('1', 'Молоко', 'Молочное и яйца'),
  mk('2', 'Батон', 'Хлеб и выпечка'),
  mk('3', 'Огурцы', 'Овощи и фрукты'),
  mk('4', 'Творог', 'Молочное и яйца', { done: true }),
]

const mountList = (props: Record<string, unknown> = {}) =>
  mount(ItemList, { props: { items, list: 'shopping', hideDone: false, authors: {}, showAuthor: false, ...props } })

describe('ItemList', () => {
  test('hideDone drops done items and says how many are hidden', () => {
    const w = mountList({ hideDone: true })
    expect(w.text()).not.toContain('Творог')
    expect(w.text()).toContain('1 отмеченных скрыто')
  })

  test('without hideDone done items stay and there is no caption', () => {
    const w = mountList()
    expect(w.text()).toContain('Творог')
    expect(w.text()).not.toContain('скрыто')
  })

  test('shopping sections are headed by categories in the fixed order', () => {
    const w = mountList()
    expect(w.findAll('.cat').map((c) => c.text())).toEqual(['Овощи и фрукты', 'Молочное и яйца', 'Хлеб и выпечка'])
  })

  test('todo list has no section headings', () => {
    const w = mountList({ list: 'todo', items: [mk('5', 'Позвонить маме', '', { list: 'todo' })] })
    expect(w.find('.cat').exists()).toBe(false)
    expect(w.text()).toContain('Позвонить маме')
  })

  test('the add row is first and relays add; rows relay toggle with the item id', async () => {
    const w = mountList()
    expect(w.element.querySelector('.add-row')).toBe(w.element.firstElementChild)
    await w.find('.add-row input').setValue('Сыр')
    await w.find('.add-row').trigger('submit')
    expect(w.emitted('add')).toEqual([['Сыр']])
    ;(w.find('input[type=checkbox]').element as HTMLInputElement).click()
    expect(w.emitted('toggle')).toEqual([['3', true]])
  })
})
