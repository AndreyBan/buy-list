<script setup lang="ts">
import { computed } from 'vue'
import { buildSections, type Item } from '../lib/view'
import AddItemRow from './AddItemRow.vue'
import ItemRow from './ItemRow.vue'

export type Author = { color: string; initial: string }

const props = defineProps<{
  items: Item[]
  list: 'shopping' | 'todo'
  hideDone: boolean
  showAuthor: boolean
  authors: Record<string, Author>
}>()
const emit = defineEmits<{
  add: [text: string]
  toggle: [id: string, done: boolean]
  edit: [id: string, text: string]
  remove: [id: string]
}>()

const view = computed(() => buildSections(props.items, props.list, { hideDone: props.hideDone }))
</script>

<template>
  <div class="item-list">
    <AddItemRow @add="(t) => emit('add', t)" />
    <section v-for="(s, i) in view.sections" :key="s.title ?? i">
      <div v-if="s.title" class="cat">{{ s.title }}</div>
      <ItemRow
        v-for="it in s.items"
        :key="it.id"
        :item="it"
        :show-author="showAuthor"
        :author-color="authors[it.created_by]?.color"
        :author-initial="authors[it.created_by]?.initial"
        @toggle="(done) => emit('toggle', it.id, done)"
        @edit="(text) => emit('edit', it.id, text)"
        @remove="emit('remove', it.id)"
      />
    </section>
    <div v-if="view.hiddenDone > 0" class="hidden-note">{{ view.hiddenDone }} отмеченных скрыто</div>
  </div>
</template>

<style scoped>
.cat { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; color: #999; margin: 10px 0 4px; }
.hidden-note { text-align: center; color: #aaa; font-size: 12px; margin: 10px 0; }
</style>
