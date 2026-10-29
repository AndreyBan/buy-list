<script setup lang="ts">
import { ref } from 'vue'

const emit = defineEmits<{ add: [text: string] }>()
const text = ref('')

function submit() {
  const clean = text.value.trim()
  if (!clean) return
  emit('add', clean)
  text.value = '' // the input keeps focus, so the next item can be typed right away
}
</script>

<template>
  <form class="add-row" @submit.prevent="submit">
    <input
      v-model="text"
      type="text"
      enterkeyhint="done"
      autocomplete="off"
      autocapitalize="sentences"
      placeholder="＋ Добавить пункт…"
      aria-label="Добавить пункт"
    />
  </form>
</template>

<style scoped>
.add-row { margin-bottom: 4px; }
input {
  width: 100%; box-sizing: border-box; font: inherit; padding: 9px 10px; border-radius: 10px;
  border: 1.5px dashed #c8c8d0; background: transparent; color: #1d1d1f; outline: none;
}
input:focus { border: 1.5px solid #3651d4; background: #fff; }
</style>
