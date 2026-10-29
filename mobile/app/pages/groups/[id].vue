<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { me } from '../../lib/api'
import type { GroupRow } from '../../lib/db'
import { deleteGroup, kickMember, leaveGroup, renameGroup } from '../../lib/groupActions'
import { fetchMembers, type Member } from '../../lib/invites'
import { getDb } from '../../lib/session'
import { useLive } from '../../composables/useLive'
import InviteSheet from '../../components/InviteSheet.vue'
import Snackbar from '../../components/Snackbar.vue'

const route = useRoute()
const router = useRouter()
const db = getDb()
const groupId = String(route.params.id)

// undefined while loading, null once the group is known to be gone (left, removed, deleted)
const group = useLive<GroupRow | null | undefined>(async () => (await db.groups.get(groupId)) ?? null, undefined)
const personalId = useLive<string | null>(async () => (await db.groups.filter((g) => g.is_personal === true).first())?.id ?? null, null)
const localMemberCount = useLive<number>(() => db.members.filter((m) => m.group === groupId).count(), 0)

const name = computed(() => String(group.value?.name ?? ''))
const groupRef = computed(() => ({ id: groupId, name: name.value }))

const members = ref<Member[]>([])
const loaded = ref(false)
const failed = ref(false)
const inviting = ref(false)

const mine = computed(() => members.value.find((m) => m.id === me()))
const isOwner = computed(() => mine.value?.isOwner === true)

async function load() {
  failed.value = false
  try {
    members.value = await fetchMembers(groupId)
    loaded.value = true
  } catch {
    failed.value = true
  }
}
onMounted(load)
watch(localMemberCount, load) // somebody joined or was removed: the sync brought the change

watch(
  group,
  (g) => {
    if (g === null || g?.is_personal === true) void router.replace('/')
  },
  { immediate: true },
)

const label = (m: Member) => m.name || m.email || '?'

async function onRename() {
  await renameGroup(groupRef.value)
}

async function onLeave() {
  if (await leaveGroup(groupRef.value, personalId.value)) await router.replace('/')
}

async function onDelete() {
  if (await deleteGroup(groupRef.value, personalId.value)) await router.replace('/')
}

async function onKick(m: Member) {
  if (await kickMember(groupRef.value, m.id, label(m))) await load()
}
</script>

<template>
  <main class="grp">
    <header>
      <button type="button" class="back" aria-label="Назад" @click="router.back()">‹</button>
      <h1>{{ name }}</h1>
    </header>

    <section>
      <h2>Участники</h2>
      <p v-if="failed" class="error">
        Не удалось загрузить участников. Нужна связь. <button type="button" class="link" @click="load">Повторить</button>
      </p>
      <ul v-else-if="loaded">
        <li v-for="m in members" :key="m.id" class="member">
          <span class="dot" :style="{ background: m.color || '#999' }">{{ label(m).trim().charAt(0).toUpperCase() }}</span>
          <span class="who">
            <span class="nm">{{ label(m) }}<template v-if="m.id === me()"> (вы)</template></span>
            <span v-if="m.isOwner" class="role">владелец</span>
          </span>
          <button v-if="isOwner && !m.isOwner" type="button" class="link danger" @click="onKick(m)">Исключить</button>
        </li>
      </ul>
      <p v-else class="hint">Загружаю…</p>
    </section>

    <div class="actions">
      <button type="button" class="primary" @click="inviting = true">Пригласить</button>
      <button type="button" @click="onRename">Переименовать</button>
      <button type="button" class="danger" @click="onLeave">Выйти из группы</button>
      <button v-if="isOwner" type="button" class="danger" @click="onDelete">Удалить группу</button>
    </div>

    <InviteSheet v-if="inviting" :group-id="groupId" :group-name="name" :is-owner="isOwner" @close="inviting = false" />
    <Snackbar />
  </main>
</template>

<style scoped>
.grp { max-width: 32rem; margin: 0 auto; padding: calc(8px + env(safe-area-inset-top)) 16px 24px; display: grid; gap: 16px; align-content: start; color: #1d1d1f; }
header { display: flex; align-items: center; gap: 8px; }
h1 { margin: 0; font-size: 18px; }
h2 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: #666; text-transform: uppercase; letter-spacing: 0.04em; }
.back { border: none; background: none; font-size: 28px; line-height: 1; padding: 0 8px; color: #444; }
ul { list-style: none; margin: 0; padding: 0; background: #fff; border-radius: 12px; }
.member { display: flex; align-items: center; gap: 12px; padding: 10px 14px; }
.member + .member { border-top: 1px solid #eee; }
.dot { flex: none; width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; color: #fff; font-weight: 600; }
.who { flex: 1; min-width: 0; display: grid; }
.nm { overflow: hidden; text-overflow: ellipsis; }
.role { font-size: 12px; color: #888; }
.actions { display: grid; gap: 8px; }
button { font: inherit; padding: 12px; border: none; border-radius: 10px; background: #e7e7ec; color: #1d1d1f; }
button.primary { background: #3651d4; color: #fff; }
button.danger { color: #c0392b; }
button.link { background: none; padding: 4px 8px; color: #3651d4; }
button.link.danger { color: #c0392b; }
.hint { margin: 0; color: #555; }
.error { margin: 0; color: #b00020; }
</style>
