import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, expect, test, vi } from 'vitest'

const native = vi.hoisted(() => ({ status: vi.fn(), list: vi.fn(), select: vi.fn(), sync: vi.fn(), pause: vi.fn() }))
const pb = vi.hoisted(() => ({ baseURL: 'https://pocketbase.test', authStore: { record: { id: 'owner' } }, send: vi.fn() }))
vi.mock('@capacitor/core', () => ({ Capacitor: { getPlatform: () => 'android' }, registerPlugin: () => native }))
vi.mock('../app/lib/api', () => ({ pb }))

import DeviceCalendarSettings from '../app/components/DeviceCalendarSettings.vue'

beforeEach(() => {
  vi.clearAllMocks()
  native.status.mockResolvedValue({ deviceId: 'test-device', permitted: true, configured: false })
  native.list.mockResolvedValue({ permitted: true, calendars: [
    { id: '4', name: 'Мой телефон', account: '' }, { id: '5', name: 'Семейный', account: 'Samsung' },
  ] })
  native.select.mockResolvedValue(undefined)
  let mode = 'google'
  pb.send.mockImplementation(async (_path, options) => {
    if (options?.method === 'PUT') mode = options.body.mode
    return { mode, selectedHere: mode === 'device', calendarId: '', reminders: [] }
  })
})

test('chooses a writable Android calendar and can switch future reminders back to Google', async () => {
  const page = mount(DeviceCalendarSettings)
  await flushPromises()
  await page.get('[data-test="choose-device-calendar"]').trigger('click')
  await flushPromises()
  await page.get('select').setValue('5')
  await page.get('[data-test="save-device-calendar"]').trigger('click')
  await flushPromises()
  expect(native.select).toHaveBeenCalledWith({ userId: 'owner', calendarId: '5', baseUrl: 'https://pocketbase.test' })
  expect(pb.send).toHaveBeenCalledWith('/api/buylist/device-calendar', {
    method: 'PUT', body: { mode: 'device', deviceId: 'test-device', calendarId: '5' },
  })
  expect(page.text()).toContain('Новые дела → календарь телефона')
  await page.get('[data-test="choose-google-calendar"]').trigger('click')
  await flushPromises()
  expect(pb.send).toHaveBeenCalledWith('/api/buylist/device-calendar', { method: 'PUT', body: { mode: 'google' } })
  expect(page.text()).toContain('Новые дела → Google Календарь')
  page.unmount()
})

test('explains calendar permission denial without changing the destination', async () => {
  native.list.mockResolvedValueOnce({ permitted: false })
  const page = mount(DeviceCalendarSettings)
  await flushPromises()
  await page.get('[data-test="choose-device-calendar"]').trigger('click')
  await flushPromises()
  expect(page.text()).toContain('Разреши Buy List доступ к календарю')
  expect(native.select).not.toHaveBeenCalled()
  expect(pb.send).not.toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ method: 'PUT' }))
  page.unmount()
})
