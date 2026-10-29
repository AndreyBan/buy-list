<script setup lang="ts">
import { computed } from 'vue'

export type ChipGroup = { id: string; name: string; is_personal: boolean }

const props = defineProps<{ groups: ChipGroup[]; current: string; badges: Record<string, number> }>()
const emit = defineEmits<{ select: [id: string]; add: [] }>()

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
    <button type="button" class="chip plus" aria-label="Новая группа" @click="emit('add')">＋</button>
  </nav>
</template>

<style scoped>
.chips { display: flex; gap: 6px; padding: 4px 14px 10px; overflow-x: auto; scrollbar-width: none; }
.chips::-webkit-scrollbar { display: none; }
.chip { flex: none; border: none; font: inherit; font-size: 12px; padding: 5px 11px; border-radius: 16px; background: #e7e7ec; white-space: nowrap; color: #444; }
.chip.act { background: #3651d4; color: #fff; }
.badge { display: inline-block; background: #3651d4; color: #fff; font-size: 9px; border-radius: 8px; padding: 0 5px; margin-left: 4px; }
.chip.act .badge { background: #fff; color: #3651d4; }
</style>
