<script setup lang="ts">
import { onBeforeUnmount, onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { App } from '@capacitor/app'
import { pb, authReady } from './lib/api'
import { joinByLink, joinMessage } from './lib/invites'
import { startSession } from './lib/session'
import { useUi } from './stores/ui'

const ui = useUi()
const router = useRouter()

// A signed-out user may stay on /join: pasting or scanning an invite there leads to the login with the invite kept.
const openWhenSignedOut = ['/login', '/join']

watch(
  () => ui.needLogin,
  (need) => {
    if (need && !openWhenSignedOut.includes(router.currentRoute.value.path)) void router.replace('/login')
  },
)

// Invite links (`buylist://join?token=…`, or the public /i/… link opened in the app) wait for the startup below:
// joining needs the token checked and the sync running.
let started!: () => void
const startedUp = new Promise<void>((resolve) => (started = resolve))
let lastLink = { url: '', at: 0 }

async function onLink(url: string) {
  // The launch URL can arrive twice (getLaunchUrl and appUrlOpen).
  const now = Date.now()
  if (url === lastLink.url && now - lastLink.at < 3000) return
  lastLink = { url, at: now }
  await startedUp
  const outcome = await joinByLink(url)
  if (outcome === 'joined') {
    ui.snackbar = { text: 'Вы в группе' }
    if (router.currentRoute.value.path !== '/') await router.replace('/')
  } else if (outcome === 'login') {
    if (router.currentRoute.value.path !== '/login') await router.replace('/login')
  } else if (outcome !== 'bad_link') {
    ui.snackbar = { text: joinMessage[outcome] }
  }
}

let removeLinkListener: (() => void) | undefined

onMounted(async () => {
  void App.addListener('appUrlOpen', (e) => void onLink(e.url)).then(
    (h) => (removeLinkListener = () => void h.remove()),
    () => {}, // not running in the app shell
  )
  void App.getLaunchUrl().then((r) => r?.url && onLink(r.url), () => {})

  await authReady()
  if (!pb.authStore.token) {
    ui.needLogin = true
    started()
    return
  }
  // Refreshes the token, pulls, subscribes to realtime and flushes the queue; a 401 sets needLogin.
  await startSession().finally(started)
})

onBeforeUnmount(() => removeLinkListener?.())
</script>

<template>
  <NuxtPage />
</template>

<style>
html, body { margin: 0; background: #f6f6f8; }
body { font: 14px/1.35 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; -webkit-tap-highlight-color: transparent; }
</style>
