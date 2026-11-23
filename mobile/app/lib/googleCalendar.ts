import { Capacitor, registerPlugin } from '@capacitor/core'
import { pb } from './api'

export type CalendarStatus = 'unavailable' | 'disconnected' | 'connected' | 'reconnect_required'

const root = '/api/buylist/google-calendar'
const androidBrowser = Capacitor.getPlatform() === 'android'
  ? registerPlugin<{ open(options: { url: string }): Promise<void> }>('BuylistBrowser')
  : null

async function connect(): Promise<void> {
  // Open while this is still a click handler so browser popup blockers let it through.
  const popup = androidBrowser ? null : window.open('', '_blank')
  if (!androidBrowser && !popup) throw new Error('Could not open browser window')
  if (popup) popup.opener = null

  try {
    const { authorizationUrl } = await pb.send<{ authorizationUrl: string }>(`${root}/connect`, { method: 'POST' })
    const url = new URL(authorizationUrl)
    if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth' || url.username || url.password) {
      throw new Error('Invalid Google authorization URL')
    }
    if (androidBrowser) await androidBrowser.open({ url: url.href })
    else popup?.location.replace(url.href)
  } catch (error) {
    popup?.close()
    throw error
  }
}

export const googleCalendar = {
  connect,
  status: async () => (await pb.send<{ status: CalendarStatus }>(`${root}/status`)).status,
  disconnect: () => pb.send(`${root}/connection`, { method: 'DELETE' }),
}
