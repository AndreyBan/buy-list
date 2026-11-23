<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { me } from '../lib/api'
import type { GroupRow, MemberRow, VoiceJobRow } from '../lib/db'
import { addItem, clearDone, clearList, editText, removeItem, restoreItem, restoreMany, setDone } from '../lib/ops'
import { getHideDone, getLastSeen, setHideDone, setLastSeen } from '../lib/prefs'
import { createGroup, leaveGroup, renameGroup } from '../lib/groupActions'
import { getDb } from '../lib/session'
import { buildSections, type Item } from '../lib/view'
import { useLive } from '../composables/useLive'
import { useUi } from '../stores/ui'
import BottomBar from '../components/BottomBar.vue'
import ItemList, { type Author } from '../components/ItemList.vue'
import ListChips, { type ChipGroup } from '../components/ListChips.vue'
import MenuSheet from '../components/MenuSheet.vue'
import MicButton from '../components/MicButton.vue'
import Snackbar from '../components/Snackbar.vue'
import VoicePending from '../components/VoicePending.vue'

const ui = useUi()
const router = useRouter()
const db = getDb()

const groupRows = useLive<GroupRow[]>(() => db.groups.toArray(), [])
const memberRows = useLive<MemberRow[]>(() => db.members.toArray(), [])
const allItems = useLive<Item[]>(() => db.items.toArray(), [])
const voiceJobs = useLive<VoiceJobRow[]>(() => db.voiceJobs.toArray(), [])

const groups = computed<ChipGroup[]>(() =>
  groupRows.value.map((g) => ({ id: g.id, name: String(g.name ?? ''), is_personal: g.is_personal === true })),
)
const group = computed(() => groups.value.find((g) => g.id === ui.currentGroup) ?? groups.value.find((g) => g.is_personal) ?? groups.value[0])
const groupId = computed(() => group.value?.id ?? '')
const list = computed(() => ui.currentList)
const title = computed(() => (list.value === 'shopping' ? 'Покупки' : 'Дела'))

// --- "checked items hidden" preference, per group and list -----------------------------------------
const hideDone = ref(false)
watch(
  [groupId, list],
  ([g, l]) => {
    hideDone.value = g ? getHideDone(g, l) : false
  },
  { immediate: true },
)
function toggleHide() {
  hideDone.value = !hideDone.value
  if (groupId.value) setHideDone(groupId.value, list.value, hideDone.value)
}

// --- items of the shown group -----------------------------------------------------------------------
const groupItems = computed(() => allItems.value.filter((i) => i.group === groupId.value))
const counts = computed(() => ({
  todo: buildSections(groupItems.value, 'todo', { hideDone: true }).undone,
  shopping: buildSections(groupItems.value, 'shopping', { hideDone: true }).undone,
}))
const hiddenCount = computed(() => buildSections(groupItems.value, list.value, { hideDone: hideDone.value }).hiddenDone)

const groupVoiceJobs = computed(() =>
  voiceJobs.value.filter((j) => j.group === groupId.value).sort((a, b) => a.createdAt - b.createdAt),
)

const groupMembers = computed(() => memberRows.value.filter((m) => m.group === groupId.value))
const authors = computed<Record<string, Author & { name: string }>>(() => {
  const out: Record<string, Author & { name: string }> = {}
  for (const m of groupMembers.value) {
    const name = String(m.name || m.email || '?')
    out[m.user] = { name, color: String(m.color || '#999'), initial: name.trim().charAt(0).toUpperCase() }
  }
  return out
})
const showAuthor = computed(() => !group.value?.is_personal && groupMembers.value.length > 1)

const selectedAuthor = ref<string | null>(null)
const authorOptions = computed(() => {
  if (!group.value || group.value.is_personal || list.value !== 'todo') return []
  const authorIds = new Set(groupItems.value.filter((i) => !i.deleted && i.list === 'todo').map((i) => i.created_by ?? ''))
  const hasAnonymous = authorIds.delete('')
  const options = [...authorIds]
    .map((id) => ({ id, name: authors.value[id]?.name ?? `Неизвестный автор (${id.slice(-6)})` }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  if (hasAnonymous) options.push({ id: '', name: 'Без автора' })
  return options
})
watch([groupId, list], () => { selectedAuthor.value = null })
watch(authorOptions, (options) => {
  if (!options.some((author) => author.id === selectedAuthor.value)) selectedAuthor.value = null
})
const filteredItems = computed(() => {
  const id = selectedAuthor.value
  return id === null ? groupItems.value : groupItems.value.filter((i) => (i.created_by ?? '') === id)
})

// --- "new since last visit" badges --------------------------------------------------------------------
const seen = ref<Record<string, string>>({})
const asIso = (t: string) => t.replace(' ', 'T') // PocketBase timestamps use a space, lastSeen is ISO

function markSeen(id: string) {
  const iso = new Date().toISOString()
  setLastSeen(id, iso)
  seen.value = { ...seen.value, [id]: iso }
}

// A group met for the first time starts "seen": its existing items are not news.
watch(
  groups,
  (gs) => {
    for (const g of gs) if (!seen.value[g.id] && !getLastSeen(g.id)) markSeen(g.id)
  },
  { immediate: true },
)

watch(
  groupId,
  (now, before) => {
    if (before) markSeen(before)
    if (now) markSeen(now)
  },
  { immediate: true },
)
onBeforeUnmount(() => groupId.value && markSeen(groupId.value))

const badges = computed(() => {
  const mine = me()
  const out: Record<string, number> = {}
  for (const i of allItems.value) {
    if (i.deleted || i.created_by === mine) continue
    const last = seen.value[i.group] ?? getLastSeen(i.group)
    if (last && asIso(i.created) > last) out[i.group] = (out[i.group] ?? 0) + 1
  }
  return out
})

function selectGroup(id: string) {
  ui.currentGroup = id
}

// --- item actions ---------------------------------------------------------------------------------------
// The checkbox already changed on screen (ItemRow); the write below only has to catch up.
function onToggle(id: string, done: boolean) {
  void setDone(db, me() ?? '', id, done)
}

function onAdd(text: string) {
  if (groupId.value) void addItem(db, me() ?? '', groupId.value, list.value, text)
}

function onEdit(id: string, text: string) {
  void editText(db, id, text)
}

async function onRemove(id: string) {
  await removeItem(db, id)
  ui.snackbar = { text: 'Пункт убран', actionLabel: 'Отменить', onAction: () => void restoreItem(db, id) }
}

// --- menu ------------------------------------------------------------------------------------------------
const menuOpen = ref(false)
const canClearList = computed(() => groupItems.value.some((i) => i.list === list.value && !i.deleted))

async function onClearItems(scope: 'done' | 'all') {
  const clear = scope === 'done' ? clearDone : clearList
  const ids = await clear(db, groupId.value, list.value)
  if (!ids.length) {
    if (scope === 'done') ui.snackbar = { text: 'Отмеченных нет' }
    return
  }
  ui.snackbar = {
    text: scope === 'done' ? `Убрано: ${ids.length}` : 'Список очищен',
    actionLabel: 'Отменить',
    onAction: () => void restoreMany(db, ids),
  }
}

function onMembers() {
  void router.push(`/groups/${groupId.value}`)
}

const personalId = computed(() => groups.value.find((x) => x.is_personal)?.id ?? null)

function onRename() {
  if (group.value) void renameGroup(group.value)
}

function onLeave() {
  if (group.value) void leaveGroup(group.value, personalId.value)
}
</script>

<template>
  <main class="screen">
    <header class="top">
      <h1 class="title">{{ title }}</h1>
      <button type="button" class="ico" :class="{ on: hideDone }" :aria-pressed="hideDone" aria-label="Скрыть отмеченные" @click="toggleHide">👁</button>
      <button type="button" class="ico" aria-label="Меню" @click="menuOpen = true">⋮</button>
    </header>
    <ListChips :groups="groups" :current="groupId" :badges="badges" @select="selectGroup" @new-group="createGroup" @join="router.push('/join')" />
    <div v-if="authorOptions.length" class="author-filter">
      <label for="author-filter">Автор</label>
      <select id="author-filter" v-model="selectedAuthor" :class="{ active: selectedAuthor !== null }">
        <option :value="null">Все авторы</option>
        <option v-for="author in authorOptions" :key="author.id" :value="author.id">{{ author.name }}</option>
      </select>
    </div>
    <div class="body">
      <ItemList
        :items="filteredItems"
        :list="list"
        :hide-done="hideDone"
        :show-author="showAuthor"
        :authors="authors"
        @add="onAdd"
        @toggle="onToggle"
        @edit="onEdit"
        @remove="onRemove"
      />
      <VoicePending :jobs="groupVoiceJobs" />
    </div>
    <BottomBar :list="list" :counts="counts" @switch="(l) => (ui.currentList = l)">
      <MicButton :group="groupId" />
    </BottomBar>
    <MenuSheet
      v-if="menuOpen"
      :is-personal="group?.is_personal ?? true"
      :can-clear-list="canClearList"
      @close="menuOpen = false"
      @clear-done="onClearItems('done')"
      @clear-list="onClearItems('all')"
      @members="onMembers"
      @rename="onRename"
      @leave="onLeave"
      @settings="router.push('/settings')"
    />
    <Snackbar />
  </main>
</template>

<style scoped>
.screen { display: flex; flex-direction: column; height: 100dvh; background: #f6f6f8; color: #1d1d1f; padding-top: env(safe-area-inset-top); }
.top { display: flex; align-items: center; gap: 8px; padding: 6px 14px 8px; }
.title { flex: 1; margin: 0; font-size: 18px; font-weight: 700; }
.ico { width: 34px; height: 34px; border: none; border-radius: 50%; background: none; font-size: 16px; color: #444; }
.ico.on { background: #e3e8ff; color: #3651d4; }
.author-filter { display: flex; align-items: center; gap: 8px; padding: 2px 14px 6px; font-size: 13px; color: #555; }
.author-filter select { min-width: 0; max-width: 100%; min-height: 36px; padding: 0 8px; border: 1px solid #d5d5df; border-radius: 8px; background: #fff; color: #1d1d1f; font: inherit; text-overflow: ellipsis; }
.author-filter select.active { border-color: #3651d4; background: #e3e8ff; color: #3651d4; }
.body { flex: 1; overflow-y: auto; padding: 6px 14px; }
</style>
