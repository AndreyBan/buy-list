import { describe, expect, test } from 'vitest'
import { mount } from '@vue/test-utils'
import ListChips from '../app/components/ListChips.vue'

const groups = [
  { id: 'fam', name: 'Семья', is_personal: false },
  { id: 'me', name: 'ivan@x', is_personal: true },
  { id: 'dacha', name: 'Дача', is_personal: false },
]

describe('ListChips', () => {
  test('the personal group is first and is labelled «Личное»', () => {
    const w = mount(ListChips, { props: { groups, current: 'fam', badges: {} } })
    const chips = w.findAll('.chip:not(.plus)')
    expect(chips.map((c) => c.text())).toEqual(['Личное', 'Семья', 'Дача'])
  })

  test('the badge shows only for counts above zero', () => {
    const w = mount(ListChips, { props: { groups, current: 'fam', badges: { fam: 2, dacha: 0 } } })
    const badges = w.findAll('.badge')
    expect(badges).toHaveLength(1)
    expect(badges[0]!.text()).toBe('2')
    expect(w.findAll('.chip')[1]!.find('.badge').exists()).toBe(true)
  })

  test('marks the current chip and emits select', async () => {
    const w = mount(ListChips, { props: { groups, current: 'fam', badges: {} } })
    expect(w.find('.chip.act').text()).toBe('Семья')
    await w.findAll('.chip')[2]!.trigger('click')
    expect(w.emitted('select')).toEqual([['dacha']])
  })

  test('«＋» opens a sheet: «Новая группа» and «Вступить по QR» emit and close it', async () => {
    const w = mount(ListChips, { props: { groups, current: 'fam', badges: {} } })
    expect(w.find('[role=menu]').exists()).toBe(false)
    await w.find('.chip.plus').trigger('click')
    const items = w.findAll('[role=menuitem]')
    expect(items.map((b) => b.text())).toEqual(['Новая группа', 'Вступить по QR'])

    await items[0]!.trigger('click')
    expect(w.emitted('newGroup')).toHaveLength(1)
    expect(w.find('[role=menu]').exists()).toBe(false)

    await w.find('.chip.plus').trigger('click')
    await w.findAll('[role=menuitem]')[1]!.trigger('click')
    expect(w.emitted('join')).toHaveLength(1)

    await w.find('.chip.plus').trigger('click')
    await w.find('.scrim').trigger('click')
    expect(w.find('[role=menu]').exists()).toBe(false)
  })
})
