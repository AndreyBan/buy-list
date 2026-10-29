<script setup lang="ts">
import { onScopeDispose, watch } from 'vue'
import { useUi } from '../stores/ui'

const ui = useUi()
let timer: ReturnType<typeof setTimeout> | undefined

watch(
  () => ui.snackbar,
  (s) => {
    clearTimeout(timer)
    if (!s) return
    timer = setTimeout(() => {
      if (ui.snackbar === s) ui.snackbar = null
    }, 5000)
  },
  { immediate: true },
)
onScopeDispose(() => clearTimeout(timer))

function act() {
  const s = ui.snackbar
  ui.snackbar = null
  s?.onAction?.()
}
</script>

<template>
  <div v-if="ui.snackbar" class="snackbar" role="status">
    <span class="text">{{ ui.snackbar.text }}</span>
    <button v-if="ui.snackbar.actionLabel" type="button" class="action" @click="act">{{ ui.snackbar.actionLabel }}</button>
  </div>
</template>

<style scoped>
.snackbar {
  position: fixed; left: 12px; right: 12px; bottom: calc(74px + env(safe-area-inset-bottom)); z-index: 30;
  display: flex; align-items: center; gap: 12px; background: #2b2b30; color: #fff; padding: 10px 14px; border-radius: 10px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
}
.text { flex: 1; font-size: 14px; }
.action { border: none; background: none; color: #9fb0ff; font: inherit; font-weight: 600; padding: 4px 0; }
</style>
