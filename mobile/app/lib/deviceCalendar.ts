import { Capacitor, registerPlugin } from '@capacitor/core'
import { pb } from './api'

export type CalendarDestination = 'google' | 'device'
export type WritableCalendar = { id: string; name: string; account?: string }
type DeviceStatus = { deviceId: string; permitted: boolean; configured: boolean }
type ServerStatus = { mode: CalendarDestination; calendarId: string; selectedHere: boolean }

interface DeviceCalendarPlugin {
  status(options: { userId: string }): Promise<DeviceStatus>
  list(): Promise<{ permitted: boolean; calendars?: WritableCalendar[] }>
  select(options: { userId: string; calendarId: string; baseUrl: string }): Promise<void>
  sync(options: { userId: string }): Promise<void>
  pause(): Promise<void>
}

export const hasDeviceCalendar = Capacitor.getPlatform() === 'android'
const native = hasDeviceCalendar ? registerPlugin<DeviceCalendarPlugin>('BuylistDeviceCalendar') : null
const endpoint = '/api/buylist/device-calendar'
const userId = () => pb.authStore.record?.id ?? ''

export const deviceCalendar = {
  async status() {
    const device = await native?.status({ userId: userId() })
    const server = await pb.send<ServerStatus>(endpoint, { query: { deviceId: device?.deviceId } })
    return { ...server, ...device }
  },
  async list() {
    return await native?.list() ?? { permitted: false }
  },
  async choose(calendarId: string) {
    const user = userId()
    if (!native || !user) throw new Error('Android calendar is unavailable')
    const { deviceId } = await native.status({ userId: user })
    // Set up local syncing first. The server owns the destination, including the calendar for each past voice command.
    await native.select({ userId: user, calendarId, baseUrl: pb.baseURL })
    if (userId() !== user) throw new Error('Calendar account changed')
    await pb.send(endpoint, { method: 'PUT', body: { mode: 'device', deviceId, calendarId } })
  },
  chooseGoogle: () => pb.send(endpoint, { method: 'PUT', body: { mode: 'google' } }),
  sync: () => native?.sync({ userId: userId() }) ?? Promise.resolve(),
  pause: () => native?.pause() ?? Promise.resolve(),
}
