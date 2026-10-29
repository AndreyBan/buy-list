<script setup lang="ts">
defineProps<{ list: 'shopping' | 'todo'; counts: { todo: number; shopping: number } }>()
const emit = defineEmits<{ switch: [list: 'shopping' | 'todo'] }>()
</script>

<template>
  <div class="bnav">
    <button type="button" class="tab" :class="{ act: list === 'todo' }" @click="emit('switch', 'todo')">
      <span class="ic">☑</span>Дела<template v-if="counts.todo > 0"> · {{ counts.todo }}</template>
    </button>
    <div class="center"><slot /></div>
    <button type="button" class="tab" :class="{ act: list === 'shopping' }" @click="emit('switch', 'shopping')">
      <span class="ic">🛒</span>Покупки<template v-if="counts.shopping > 0"> · {{ counts.shopping }}</template>
    </button>
  </div>
</template>

<style scoped>
.bnav { display: flex; border-top: 1px solid #e3e3e8; background: #fff; align-items: center; height: 62px; padding-bottom: env(safe-area-inset-bottom); }
.tab { flex: 1; border: none; background: none; font: inherit; font-size: 11px; color: #888; text-align: center; padding: 6px 0; }
.tab.act { color: #3651d4; font-weight: 600; }
.ic { display: block; font-size: 16px; }
.center { flex: none; width: 74px; display: flex; justify-content: center; }
</style>
