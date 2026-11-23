<script setup lang="ts">
defineProps<{ isPersonal: boolean; canClearList: boolean }>()
const emit = defineEmits<{
  close: []
  clearDone: []
  clearList: []
  members: []
  rename: []
  leave: []
  settings: []
}>()

function pick(e: 'clearDone' | 'clearList' | 'members' | 'rename' | 'leave' | 'settings') {
  emit('close')
  emit(e)
}
</script>

<template>
  <div class="scrim" @click.self="emit('close')">
    <div class="sheet" role="menu">
      <button type="button" role="menuitem" @click="pick('clearDone')">Убрать отмеченные</button>
      <button type="button" role="menuitem" class="danger" :disabled="!canClearList" @click="pick('clearList')">Очистить список</button>
      <template v-if="!isPersonal">
        <button type="button" role="menuitem" @click="pick('members')">Участники и приглашение</button>
        <button type="button" role="menuitem" @click="pick('rename')">Переименовать</button>
        <button type="button" role="menuitem" class="danger" @click="pick('leave')">Выйти из группы</button>
      </template>
      <button type="button" role="menuitem" @click="pick('settings')">Настройки</button>
    </div>
  </div>
</template>

<style scoped>
.scrim { position: fixed; inset: 0; z-index: 20; background: rgba(0, 0, 0, 0.3); display: flex; align-items: flex-end; }
.sheet { width: 100%; background: #fff; border-radius: 16px 16px 0 0; padding: 8px 0 calc(8px + env(safe-area-inset-bottom)); }
.sheet button { display: block; width: 100%; text-align: left; border: none; background: none; font: inherit; font-size: 16px; padding: 14px 20px; color: #1d1d1f; }
.sheet button.danger { color: #c0392b; }
.sheet button:disabled { color: #888; }
</style>
