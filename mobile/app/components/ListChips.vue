<script setup lang="ts">
import { computed, ref } from 'vue'

export type ChipGroup = { id: string; name: string; is_personal: boolean }

const props = defineProps<{ groups: ChipGroup[]; current: string; badges: Record<string, number> }>()
const emit = defineEmits<{ select: [id: string]; newGroup: []; join: [] }>()

const adding = ref(false)
function pick(e: 'newGroup' | 'join') {
  adding.value = false
  if (e === 'newGroup') emit('newGroup')
  else emit('join')
}

const ordered = computed(() => [...props.groups.filter((g) => g.is_personal), ...props.groups.filter((g) => !g.is_personal)])
</script>

<template>
  <nav class="chips">
    <button
      v-for="g in ordered"
      :key="g.id"
      type="button"
      class="chip"
      :class="{ act: g.id === current }"
      @click="emit('select', g.id)"
    >
      {{ g.is_personal ? 'Личное' : g.name }}<span v-if="(badges[g.id] ?? 0) > 0" class="badge">{{ badges[g.id] }}</span>
    </button>
    <button type="button" class="chip plus" aria-label="Новая группа" @click="adding = true">＋</button>
  </nav>
  <div v-if="adding" class="scrim" @click.self="adding = false">
    <div class="sheet" role="menu">
      <button type="button" role="menuitem" @click="pick('newGroup')">Новая группа</button>
      <button type="button" role="menuitem" @click="pick('join')">Вступить по QR</button>
    </div>
  </div>
</template>

<style scoped>
.chips { display: flex; gap: 6px; padding: 4px 14px 10px; overflow-x: auto; scrollbar-width: none; }
.chips::-webkit-scrollbar { display: none; }
.chip { flex: none; border: none; font: inherit; font-size: 12px; padding: 5px 11px; border-radius: 16px; background: #e7e7ec; white-space: nowrap; color: #444; }
.chip.act { background: #3651d4; color: #fff; }
.badge { display: inline-block; background: #3651d4; color: #fff; font-size: 9px; border-radius: 8px; padding: 0 5px; margin-left: 4px; }
.chip.act .badge { background: #fff; color: #3651d4; }
.scrim { position: fixed; inset: 0; z-index: 20; background: rgba(0, 0, 0, 0.3); display: flex; align-items: flex-end; }
.sheet { width: 100%; background: #fff; border-radius: 16px 16px 0 0; padding: 8px 0 calc(8px + env(safe-area-inset-bottom)); }
.sheet button { display: block; width: 100%; text-align: left; border: none; background: none; font: inherit; font-size: 16px; padding: 14px 20px; color: #1d1d1f; }
</style>
