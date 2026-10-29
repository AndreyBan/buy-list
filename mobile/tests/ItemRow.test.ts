import { describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import ItemRow from '../app/components/ItemRow.vue'
import type { Item } from '../app/lib/view'

const item: Item = {
  id: 'i1', group: 'g', list: 'shopping', text: 'Молоко', qty: '2 л', category: 'Молочное и яйца', done: false,
  done_by: '', done_at: '', created_by: 'u1', source: 'text', deleted: false,
  created: '2026-10-29 10:00:00.000Z', updated: '2026-10-29 10:00:00.000Z',
}

const mountRow = (props: Record<string, unknown> = {}) =>
  mount(ItemRow, { props: { item, showAuthor: false, ...props }, attachTo: document.body })

describe('ItemRow', () => {
  test('tapping the checkbox emits toggle and the box is checked immediately, before any await', () => {
    const w = mountRow()
    const box = w.find('input[type=checkbox]').element as HTMLInputElement
    expect(box.checked).toBe(false)
    box.click()
    expect(box.checked).toBe(true)
    expect(w.emitted('toggle')).toEqual([[true]])
    w.unmount()
  })

  test('the row looks done right after the tap even if the prop has not changed yet', async () => {
    const w = mountRow()
    ;(w.find('input[type=checkbox]').element as HTMLInputElement).click()
    await nextTick()
    expect(w.find('.it').classes()).toContain('done')
    w.unmount()
  })

  test('follows the prop when the item changes from outside', async () => {
    const w = mountRow()
    await w.setProps({ item: { ...item, done: true } })
    expect((w.find('input[type=checkbox]').element as HTMLInputElement).checked).toBe(true)
    w.unmount()
  })

  test('tap on the text opens an input; submitting emits edit with the new text', async () => {
    const w = mountRow()
    await w.find('.text').trigger('click')
    const input = w.find('input.edit')
    expect(input.exists()).toBe(true)
    await input.setValue('Сметана 20%')
    await w.find('form').trigger('submit')
    expect(w.emitted('edit')).toEqual([['Сметана 20%']])
    expect(w.find('input.edit').exists()).toBe(false)
    w.unmount()
  })

  test('empty text does not emit edit and leaves edit mode', async () => {
    const w = mountRow()
    await w.find('.text').trigger('click')
    await w.find('input.edit').setValue('   ')
    await w.find('form').trigger('submit')
    expect(w.emitted('edit')).toBeUndefined()
    expect(w.find('input.edit').exists()).toBe(false)
    w.unmount()
  })

  test('Escape cancels the edit', async () => {
    const w = mountRow()
    await w.find('.text').trigger('click')
    await w.find('input.edit').setValue('Другое')
    await w.find('input.edit').trigger('keydown', { key: 'Escape' })
    expect(w.emitted('edit')).toBeUndefined()
    expect(w.find('input.edit').exists()).toBe(false)
    w.unmount()
  })

  test('unchanged text is not emitted as an edit', async () => {
    const w = mountRow()
    await w.find('.text').trigger('click')
    await w.find('form').trigger('submit')
    expect(w.emitted('edit')).toBeUndefined()
    w.unmount()
  })

  test('shows quantity and the author badge only when asked', () => {
    const w = mountRow({ showAuthor: true, authorColor: '#e07a5f', authorInitial: 'М' })
    expect(w.find('.q').text()).toBe('2 л')
    expect(w.find('.who').text()).toBe('М')
    w.unmount()
    const w2 = mountRow({ showAuthor: false, authorInitial: 'М' })
    expect(w2.find('.who').exists()).toBe(false)
    w2.unmount()
  })

  function swipe(w: ReturnType<typeof mountRow>, dx: number) {
    const root = w.find('.row').element as HTMLElement
    vi.spyOn(root, 'getBoundingClientRect').mockReturnValue({ width: 300 } as DOMRect)
    const it = w.find('.it')
    return (async () => {
      await it.trigger('pointerdown', { clientX: 250, clientY: 10, pointerId: 1 })
      await it.trigger('pointermove', { clientX: 250 + dx, clientY: 12, pointerId: 1 })
      await it.trigger('pointerup', { clientX: 250 + dx, clientY: 12, pointerId: 1 })
    })()
  }

  test('swipe left by more than 40% of the width removes', async () => {
    const w = mountRow()
    await swipe(w, -130)
    expect(w.emitted('remove')).toHaveLength(1)
    w.unmount()
  })

  test('a shorter swipe does not remove', async () => {
    const w = mountRow()
    await swipe(w, -100)
    expect(w.emitted('remove')).toBeUndefined()
    w.unmount()
  })
})
