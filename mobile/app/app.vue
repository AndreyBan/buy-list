<script setup lang="ts">
import { onMounted, watch } from 'vue'
import { useRouter } from 'vue-router'
import { pb, authReady } from './lib/api'
import { startSession } from './lib/session'
import { useUi } from './stores/ui'

const ui = useUi()
const router = useRouter()

watch(
  () => ui.needLogin,
  (need) => {
    if (need && router.currentRoute.value.path !== '/login') void router.replace('/login')
  },
)

onMounted(async () => {
  await authReady()
  if (!pb.authStore.token) {
    ui.needLogin = true
    return
  }
  // Refreshes the token, pulls, subscribes to realtime and flushes the queue; a 401 sets needLogin.
  await startSession()
})
</script>

<template>
  <NuxtPage />
</template>

<style>
html, body { margin: 0; background: #f6f6f8; }
body { font: 14px/1.35 system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif; -webkit-tap-highlight-color: transparent; }
</style>
