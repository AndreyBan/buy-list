<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import type { Item } from '../lib/view'

const props = defineProps<{ item: Item; showAuthor: boolean; authorColor?: string; authorInitial?: string }>()
const emit = defineEmits<{ toggle: [done: boolean]; edit: [text: string]; remove: [] }>()

// The checkbox state is local: the tap must show at once, the database write and the sync follow later.
const checked = ref(props.item.done)
watch(() => props.item.done, (v) => (checked.value = v))

function onCheck(e: Event) {
  checked.value = (e.target as HTMLInputElement).checked
  emit('toggle', checked.value)
}

// --- text editing -------------------------------------------------------------------------------
const editing = ref(false)
const draft = ref('')
const editInput = ref<HTMLInputElement | null>(null)

async function startEdit() {
  if (didDrag) return
  draft.value = props.item.text
  editing.value = true
  await nextTick()
  editInput.value?.focus()
}

function commit() {
  if (!editing.value) return
  editing.value = false
  const clean = draft.value.trim()
  if (clean && clean !== props.item.text) emit('edit', clean)
}

function cancel() {
  editing.value = false
}

// --- swipe left to remove -----------------------------------------------------------------------
const root = ref<HTMLElement | null>(null)
const dx = ref(0)
const dragging = ref(false)
let startX = 0
let startY = 0
let didDrag = false
let tracking = false

function down(e: PointerEvent) {
  if (editing.value) return
  tracking = true
  didDrag = false
  startX = e.clientX
  startY = e.clientY
}

function move(e: PointerEvent) {
  if (!tracking) return
  const mx = e.clientX - startX
  if (!didDrag && (Math.abs(mx) < 8 || Math.abs(e.clientY - startY) > Math.abs(mx))) return
  didDrag = true
  dragging.value = true
  dx.value = Math.min(0, mx)
}

function up() {
  if (!tracking) return
  tracking = false
  const width = root.value?.getBoundingClientRect().width || 0
  const remove = didDrag && width > 0 && -dx.value > width * 0.4
  dragging.value = false
  dx.value = 0
  if (remove) emit('remove')
  // a drag must not be taken as a tap on the text; the click event fires right after pointerup
  setTimeout(() => (didDrag = false), 0)
}
</script>

<template>
  <div ref="root" class="row">
    <div class="behind" aria-hidden="true">Убрать</div>
    <div
      class="it"
      :class="{ done: checked, dragging }"
      :style="{ transform: dx ? `translateX(${dx}px)` : undefined }"
      @pointerdown="down"
      @pointermove="move"
      @pointerup="up"
      @pointercancel="up"
    >
      <label class="cb-wrap">
        <input type="checkbox" class="cb" :checked="checked" :aria-label="`Отметить: ${item.text}`" @click="onCheck" />
        <span class="box" aria-hidden="true" />
      </label>
      <form v-if="editing" class="edit-form" @submit.prevent="commit">
        <input ref="editInput" v-model="draft" class="edit" type="text" autocomplete="off" @blur="commit" @keydown.esc="cancel" />
      </form>
      <span v-else class="t">
        <span class="text" @click="startEdit">{{ item.text }}</span>
        <span v-if="item.qty" class="q"> {{ item.qty }}</span>
      </span>
      <span v-if="showAuthor && authorInitial" class="who" :style="{ background: authorColor || '#999' }">{{ authorInitial }}</span>
    </div>
  </div>
</template>

<style scoped>
.row { position: relative; margin-bottom: 5px; border-radius: 10px; overflow: hidden; background: #e8a0a0; }
.behind { position: absolute; inset: 0; display: flex; align-items: center; justify-content: flex-end; padding-right: 16px; color: #fff; font-size: 13px; }
.it {
  position: relative; display: flex; align-items: center; gap: 10px; background: #fff; padding: 9px 10px;
  border-radius: 10px; touch-action: pan-y; transition: transform 0.15s ease-out;
}
.it.dragging { transition: none; }
.cb-wrap { position: relative; width: 22px; height: 22px; flex: none; display: block; margin: -2px; }
.cb { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; z-index: 1; }
.box { position: absolute; left: 2px; top: 2px; width: 18px; height: 18px; box-sizing: border-box; border: 2px solid #b5b5bd; border-radius: 5px; }
.it.done .box { background: #3651d4; border-color: #3651d4; }
.it.done .box::after { content: '✓'; position: absolute; left: 2px; top: -2px; color: #fff; font-size: 12px; }
.t { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.it.done .t { color: #aaa; text-decoration: line-through; }
.q { color: #888; font-size: 12px; }
.edit-form { flex: 1; min-width: 0; }
.edit { width: 100%; box-sizing: border-box; font: inherit; padding: 0; border: none; border-bottom: 1.5px solid #3651d4; outline: none; background: transparent; }
.who { width: 18px; height: 18px; border-radius: 50%; font-size: 10px; color: #fff; display: flex; align-items: center; justify-content: center; flex: none; }
</style>
