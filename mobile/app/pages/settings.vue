<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { pb } from '../lib/api'
import type { GroupRow } from '../lib/db'
import { endSession, getDb } from '../lib/session'
import Snackbar from '../components/Snackbar.vue'
import { useUi } from '../stores/ui'

const router = useRouter()
const ui = useUi()
const db = getDb()

type AliceLink = { id: string; yandex_user_id?: string; application_id?: string; target_group?: string }

const link = ref<AliceLink | null>(null)
const linkFailed = ref(false)
const groups = ref<GroupRow[]>([])
const target = ref('')

const code = ref('')
const expiresAt = ref(0)
const now = ref(Date.now())
const requesting = ref(false)
const codeError = ref(false)
const loggingOut = ref(false)

const paired = computed(() => !!(link.value?.yandex_user_id || link.value?.application_id))
const secondsLeft = computed(() => Math.max(0, Math.ceil((expiresAt.value - now.value) / 1000)))
const codeAlive = computed(() => !!code.value && secondsLeft.value > 0 && !paired.value)
const timer = computed(() => `${Math.floor(secondsLeft.value / 60)}:${String(secondsLeft.value % 60).padStart(2, '0')}`)
const groupLabel = (g: GroupRow) => (g.is_personal ? 'Личное' : String(g.name ?? ''))

async function loadLink() {
  try {
    const rows = await pb.collection('alice_links').getFullList<AliceLink>()
    link.value = rows[0] ?? null
    target.value = link.value?.target_group ?? ''
    linkFailed.value = false
  } catch {
    linkFailed.value = true
  }
}

let tick: ReturnType<typeof setInterval> | undefined
let ticks = 0

function startTicking() {
  clearInterval(tick)
  ticks = 0
  tick = setInterval(() => {
    now.value = Date.now()
    // The pairing happens in Alice, not here: look for it every few seconds while the code is alive.
    if (++ticks % 3 === 0 && codeAlive.value) void loadLink()
    if (!codeAlive.value) clearInterval(tick)
  }, 1000)
}

async function connect() {
  codeError.value = false
  requesting.value = true
  try {
    const res = await pb.send<{ code: string; expiresAt: string }>('/api/buylist/alice/code', { method: 'POST' })
    code.value = res.code
    expiresAt.value = Date.parse(res.expiresAt.replace(' ', 'T'))
    now.value = Date.now()
    startTicking()
    await loadLink() // the server has just created the link record with its default group
  } catch {
    codeError.value = true
  } finally {
    requesting.value = false
  }
}

async function chooseTarget(chosen: string) {
  if (!link.value) return
  target.value = chosen
  try {
    await pb.collection('alice_links').update(link.value.id, { target_group: chosen })
    link.value = { ...link.value, target_group: chosen }
  } catch {
    target.value = link.value.target_group ?? ''
    ui.snackbar = { text: 'Не удалось сохранить. Нужна связь.' }
  }
}

async function logout() {
  if (loggingOut.value) return
  const unsent = (await db.outbox.count()) + (await db.voiceJobs.count())
  const ask = unsent > 0 ? 'Есть неотправленные изменения, они пропадут. Выйти из аккаунта?' : 'Выйти из аккаунта?'
  if (!window.confirm(ask)) return
  loggingOut.value = true
  try {
    await endSession()
  } finally {
    loggingOut.value = false
  }
  await router.replace('/login')
}

onMounted(async () => {
  void loadLink()
  // Filled by the sync; a snapshot is enough for this screen. The personal list comes first, as on the main screen.
  groups.value = (await db.groups.toArray()).sort((a, b) => Number(b.is_personal === true) - Number(a.is_personal === true))
})

onBeforeUnmount(() => clearInterval(tick))
</script>

<template>
  <main class="settings">
    <header>
      <button type="button" class="back" aria-label="Назад" @click="router.back()">‹</button>
      <h1>Настройки</h1>
    </header>

    <section>
      <h2>Алиса</h2>
      <div class="card">
        <template v-if="paired">
          <p class="ok">Алиса подключена</p>
          <label class="target">
            <span>Алиса добавляет в:</span>
            <select :value="target" @change="chooseTarget(($event.target as HTMLSelectElement).value)">
              <option v-for="g in groups" :key="g.id" :value="g.id">{{ groupLabel(g) }}</option>
            </select>
          </label>
        </template>
        <template v-else>
          <template v-if="codeAlive">
            <p class="code" aria-label="Код для Алисы">{{ code }}</p>
            <p>Скажи: «Алиса, запусти навык Домашние дела».</p>
            <p>После запуска навыка скажи: «код {{ code }}».</p>
            <p class="hint">Код действует ещё {{ timer }}</p>
          </template>
          <p v-else-if="code" class="hint">Код устарел. Получи новый.</p>
          <button type="button" class="primary" :disabled="requesting" @click="connect">Подключить Алису</button>
          <p v-if="codeError" class="error">Не удалось получить код. Нужна связь.</p>
        </template>
        <p v-if="linkFailed && !paired" class="hint">Не удалось проверить подключение. Нужна связь.</p>
      </div>
    </section>

    <section>
      <h2>Аккаунт</h2>
      <button type="button" class="danger" :disabled="loggingOut" @click="logout">Выйти из аккаунта</button>
    </section>

    <Snackbar />
  </main>
</template>

<style scoped>
.settings { max-width: 32rem; margin: 0 auto; padding: calc(8px + env(safe-area-inset-top)) 16px 24px; display: grid; gap: 16px; align-content: start; color: #1d1d1f; }
header { display: flex; align-items: center; gap: 8px; }
h1 { margin: 0; font-size: 18px; }
h2 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: #666; text-transform: uppercase; letter-spacing: 0.04em; }
.back { border: none; background: none; font-size: 28px; line-height: 1; padding: 0 8px; color: #444; }
.card { background: #fff; border-radius: 12px; padding: 14px; display: grid; gap: 10px; }
.card p { margin: 0; }
.code { font-size: 36px; font-weight: 700; letter-spacing: 0.2em; text-align: center; }
.ok { font-weight: 600; }
.target { display: grid; gap: 6px; }
select { font: inherit; padding: 10px; border-radius: 10px; border: 1px solid #ccc; background: #fff; }
button { font: inherit; padding: 12px; border: none; border-radius: 10px; background: #e7e7ec; color: #1d1d1f; width: 100%; }
button.primary { background: #3651d4; color: #fff; }
button.danger { color: #c0392b; }
.back { width: auto; }
.hint { color: #555; }
.error { color: #b00020; }
</style>
