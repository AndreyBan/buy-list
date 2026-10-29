<script setup lang="ts">
import { ref } from 'vue'
import { flushVoiceJobs, getDb } from '../lib/session'
import { createHoldSession, createRecognizer, createRecorder, type HoldSession } from '../lib/voice'
import { enqueueVoice } from '../lib/voiceQueue'
import { useUi } from '../stores/ui'

const CANCEL_DX = 80 // px of swipe to the left that cancels

const props = defineProps<{ group: string; session?: HoldSession }>()
const ui = useUi()
const session = props.session ?? createHoldSession(createRecognizer(), createRecorder())

const active = ref(false) // the button is held
const cancelling = ref(false) // the finger is far enough to the left: letting go cancels
let pointerId: number | null = null
let startX = 0

async function onDown(e: PointerEvent) {
  if (!props.group || pointerId !== null) return
  pointerId = e.pointerId
  startX = e.clientX
  active.value = true
  cancelling.value = false
  // Keeps pointermove / pointerup coming even when the finger leaves the button (the swipe-away gesture).
  ;(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(e.pointerId)
  try {
    await session.press()
  } catch {
    ui.snackbar = { text: 'Нет доступа к микрофону' }
  }
}

function onMove(e: PointerEvent) {
  if (e.pointerId !== pointerId) return
  cancelling.value = e.clientX - startX < -CANCEL_DX
}

async function finish(e: PointerEvent, aborted: boolean) {
  if (e.pointerId !== pointerId) return
  pointerId = null
  const cancel = aborted || e.clientX - startX < -CANCEL_DX
  active.value = false
  cancelling.value = false
  if (cancel) {
    await session.cancel()
    return
  }
  const result = await session.release()
  if (!result) return
  await enqueueVoice(getDb(), props.group, result)
  void flushVoiceJobs()
}
</script>

<template>
  <div class="mic-wrap">
    <div v-if="active" class="panel" :class="{ cancel: cancelling }" role="status">
      <div class="said">{{ session.partial.value || (session.mode.value === 'recorder' ? 'Запись…' : 'Слушаю…') }}</div>
      <div class="hint">отпусти — отправить, смахни влево — отмена</div>
    </div>
    <button
      type="button"
      class="mic"
      :class="{ on: active }"
      aria-label="Голос"
      :disabled="!group"
      @pointerdown.prevent="onDown"
      @pointermove="onMove"
      @pointerup="finish($event, false)"
      @pointercancel="finish($event, true)"
      @contextmenu.prevent
    >
      🎙
    </button>
  </div>
</template>

<style scoped>
.mic-wrap { position: relative; }
.mic {
  width: 58px; height: 58px; margin-top: -26px; border-radius: 50%; border: 4px solid #f6f6f8; background: #3651d4; color: #fff;
  font-size: 24px; box-shadow: 0 4px 12px rgba(54, 81, 212, 0.4);
  touch-action: none; user-select: none; -webkit-user-select: none; -webkit-touch-callout: none;
}
.mic.on { background: #d43651; transform: scale(1.12); }
.mic:disabled { background: #b8bfe6; box-shadow: none; }
.panel {
  position: fixed; left: 12px; right: 12px; bottom: calc(78px + env(safe-area-inset-bottom)); z-index: 40;
  background: #2b2b30; color: #fff; border-radius: 12px; padding: 12px 14px; box-shadow: 0 4px 14px rgba(0, 0, 0, 0.3);
}
.panel.cancel { background: #8a2b3a; }
.said { font-size: 16px; min-height: 22px; }
.hint { margin-top: 6px; font-size: 12px; color: #b9b9c2; }
</style>
