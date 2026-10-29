<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { flushVoiceJobs, getDb } from '../lib/session'
import { createHoldSession, createRecognizer, createRecorder, isOnline, VOICE_TIMING, type HoldSession } from '../lib/voice'
import { enqueueVoice } from '../lib/voiceQueue'
import { useUi } from '../stores/ui'

const CANCEL_DX = 80 // px of swipe to the left that cancels

const props = defineProps<{ group: string; session?: HoldSession }>()
const ui = useUi()
const session = props.session ?? createHoldSession(createRecognizer(), createRecorder(), isOnline)

const active = ref(false) // the button is held
const cancelling = ref(false) // the finger is far enough to the left: letting go cancels
let pointerId: number | null = null
let startX = 0
let watchdog: ReturnType<typeof setTimeout> | undefined

function endHold() {
  pointerId = null
  active.value = false
  cancelling.value = false
  clearTimeout(watchdog)
}

/**
 * Safety net for a lost pointerup / pointercancel (permission prompt, app backgrounded, button disabled, a gesture
 * taken over by the system): drops the hold, so the microphone is not left open and the button is not stuck.
 */
async function abandonHold() {
  if (pointerId === null) return
  endHold()
  await session.cancel()
}

async function onDown(e: PointerEvent) {
  if (!props.group || pointerId !== null) return
  const mine = e.pointerId
  pointerId = mine
  startX = e.clientX
  active.value = true
  cancelling.value = false
  watchdog = setTimeout(() => void abandonHold(), VOICE_TIMING.holdMaxMs)
  // Keeps pointermove / pointerup coming even when the finger leaves the button (the swipe-away gesture).
  ;(e.currentTarget as HTMLElement | null)?.setPointerCapture?.(mine)
  try {
    await session.press()
  } catch {
    ui.snackbar = { text: 'Нет доступа к микрофону' }
    if (pointerId === mine) endHold() // nothing is recording: do not wait for a release
  }
}

function onMove(e: PointerEvent) {
  if (e.pointerId !== pointerId) return
  cancelling.value = e.clientX - startX < -CANCEL_DX
}

async function finish(e: PointerEvent, aborted: boolean) {
  if (e.pointerId !== pointerId) return
  const cancel = aborted || e.clientX - startX < -CANCEL_DX
  endHold()
  if (cancel) {
    await session.cancel()
    return
  }
  const result = await session.release()
  if (!result) return
  await enqueueVoice(getDb(), props.group, result)
  void flushVoiceJobs()
}

const onHidden = () => {
  if (document.hidden) void abandonHold()
}
const onBlur = () => void abandonHold()

onMounted(() => {
  document.addEventListener('visibilitychange', onHidden)
  window.addEventListener('blur', onBlur)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onHidden)
  window.removeEventListener('blur', onBlur)
  void abandonHold()
})
// The button goes disabled (no group) or the user is moved to another group mid-hold: the recording has no target any more.
watch(() => props.group, () => void abandonHold())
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
      @lostpointercapture="abandonHold"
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
