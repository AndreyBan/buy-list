<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { joinByLink, joinMessage } from '../lib/invites'
import { useUi } from '../stores/ui'

const router = useRouter()
const ui = useUi()
const link = ref('')
const error = ref('')
const busy = ref(false)

async function join(text: string) {
  error.value = ''
  busy.value = true
  try {
    const outcome = await joinByLink(text)
    if (outcome === 'joined') await router.replace('/')
    else if (outcome === 'login') await router.replace('/login')
    else error.value = joinMessage[outcome]
  } finally {
    busy.value = false
  }
}

async function scan() {
  error.value = ''
  let raw: string | undefined
  try {
    const { BarcodeScanner } = await import('@capacitor-mlkit/barcode-scanning')
    raw = (await BarcodeScanner.scan()).barcodes[0]?.rawValue
  } catch (e) {
    // Closing the scanner counts as cancelling; anything else (no Play services module, no camera, browser) is explained.
    if (!/cancel/i.test(String((e as Error)?.message))) error.value = 'Сканер недоступен. Вставь ссылку ниже.'
    return
  }
  if (raw) await join(raw)
}
</script>

<template>
  <main class="join">
    <header>
      <button type="button" class="back" aria-label="Назад" @click="router.replace(ui.needLogin ? '/login' : '/')">‹</button>
      <h1>Вступить в группу</h1>
    </header>

    <button type="button" class="scan primary" :disabled="busy" @click="scan">Сканировать QR</button>

    <form @submit.prevent="join(link)">
      <label for="link">Вставить ссылку</label>
      <input id="link" v-model="link" inputmode="url" autocomplete="off" placeholder="https://…/i/…" />
      <button type="submit" :disabled="busy || !link.trim()">Вступить</button>
    </form>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
  </main>
</template>

<style scoped>
.join { max-width: 26rem; margin: 0 auto; padding: calc(8px + env(safe-area-inset-top)) 16px 24px; display: grid; gap: 16px; align-content: start; color: #1d1d1f; }
header { display: flex; align-items: center; gap: 8px; }
h1 { margin: 0; font-size: 18px; }
.back { border: none; background: none; font-size: 28px; line-height: 1; padding: 0 8px; color: #444; }
form { display: grid; gap: 10px; }
label { font-size: 13px; color: #666; }
input, button { font: inherit; padding: 12px; border-radius: 10px; }
input { border: 1px solid #d0d0d8; }
button { border: none; background: #e7e7ec; }
button.primary { background: #3651d4; color: #fff; }
button:disabled { opacity: 0.5; }
.error { margin: 0; color: #b00020; }
</style>
