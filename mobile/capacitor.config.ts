import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'ru.buylist.app',
  appName: 'Buy list',
  webDir: '.output/public',
  // Debug builds may talk to a LAN PocketBase over plain http.
  ...(process.env.NODE_ENV !== 'production' && { server: { cleartext: true } }),
}

export default config
