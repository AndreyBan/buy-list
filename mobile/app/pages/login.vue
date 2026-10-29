<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { acceptInvite, claimEmailInvites, confirmCode, requestCode, startLogin } from '../lib/api'
import { getPendingInvite, setPendingInvite } from '../lib/prefs'
import { startSession } from '../lib/session'
import { useUi } from '../stores/ui'

const ui = useUi()
const router = useRouter()

const email = ref('')
const code = ref('')
const otpId = ref<string | null>(null)
const busy = ref(false)
const error = ref('')
const inviteRequired = ref(false)

async function sendCode() {
  error.value = ''
  inviteRequired.value = false
  busy.value = true
  try {
    const clean = email.value.trim().toLowerCase()
    const pending = getPendingInvite()
    if ((await startLogin(clean, pending ?? undefined)) === 'invite_required') {
      inviteRequired.value = true
      return
    }
    otpId.value = await requestCode(clean)
  } catch {
    error.value = 'Не получилось отправить код. Проверь почту и связь и попробуй ещё раз.'
  } finally {
    busy.value = false
  }
}

async function signIn() {
  error.value = ''
  busy.value = true
  try {
    await confirmCode(otpId.value!, code.value.trim())
  } catch {
    error.value = 'Неверный код или он устарел.'
    busy.value = false
    return
  }
  try {
    const invite = getPendingInvite()
    if (invite) {
      try {
        const groupId = await acceptInvite(invite)
        setPendingInvite(null)
        if (groupId) ui.currentGroup = groupId // the group itself arrives with the first sync
      } catch (e) {
        // An expired or revoked link cannot be retried; any other failure keeps it for the next sign-in.
        if ((e as { status?: number }).status === 410) setPendingInvite(null)
      }
    }
    await claimEmailInvites().catch(() => {})
    ui.needLogin = false
    void startSession()
    await router.replace('/')
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="login">
    <h1>Вход</h1>

    <form v-if="!otpId" @submit.prevent="sendCode">
      <input v-model="email" type="email" inputmode="email" autocomplete="email" placeholder="Почта" required />
      <button type="submit" :disabled="busy">Получить код</button>
    </form>

    <form v-else @submit.prevent="signIn">
      <p>Код отправлен на {{ email }}</p>
      <input v-model="code" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" autocomplete="one-time-code" placeholder="6 цифр" required />
      <button type="submit" :disabled="busy">Войти</button>
    </form>

    <button type="button" class="alt" @click="router.push('/join')">Есть приглашение?</button>

    <p v-if="inviteRequired" class="note">Вход только по приглашению. Попроси ссылку у того, кто уже пользуется приложением.</p>
    <p v-if="error" class="note error">{{ error }}</p>
  </main>
</template>

<style scoped>
.login { max-width: 22rem; margin: 3rem auto; padding: 0 1rem; display: grid; gap: 1rem; }
form { display: grid; gap: 0.75rem; }
input, button { font: inherit; padding: 0.7rem; }
.note { color: #555; }
.alt { border: none; background: none; color: #3651d4; }
.error { color: #b00020; }
</style>
