<script setup lang="ts">
import type { VoiceJobRow } from '../lib/db'

/** Placeholders for voice jobs that n8n has not answered yet (jobs of the shown group). */
defineProps<{ jobs: VoiceJobRow[] }>()
</script>

<template>
  <div v-if="jobs.length" class="pending">
    <div v-for="j in jobs" :key="j.opId" class="chip" :class="j.state">
      <span class="ic" aria-hidden="true">{{ j.state === 'waiting' ? '⏳' : '🎙' }}</span>
      {{ j.state === 'waiting' ? 'Ждёт сети…' : 'Разбираю…' }}
    </div>
  </div>
</template>

<style scoped>
.pending { display: flex; flex-direction: column; gap: 6px; padding: 6px 0; }
.chip { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 10px; background: #e3e8ff; color: #3651d4; font-size: 14px; }
.chip.waiting { background: #ececf0; color: #666; }
.chip.sending .ic { animation: pulse 1.2s ease-in-out infinite; }
@keyframes pulse { 50% { opacity: 0.35; } }
</style>
