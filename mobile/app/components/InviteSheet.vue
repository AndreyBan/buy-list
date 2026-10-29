<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Share } from '@capacitor/share'
import QRCode from 'qrcode'
import { fetchInviteLink, revokeInvite, sendEmailInvite, type InviteLink } from '../lib/invites'
import { useUi } from '../stores/ui'

const props = defineProps<{ groupId: string; groupName: string; isOwner: boolean }>()
const emit = defineEmits<{ close: [] }>()

const ui = useUi()
const link = ref<InviteLink | null>(null)
const qr = ref('')
const failed = ref(false)
const email = ref('')
const emailNote = ref('')
const emailError = ref(false)
const busy = ref(false)

async function load() {
  failed.value = false
  try {
    link.value = await fetchInviteLink(props.groupId)
    qr.value = await QRCode.toDataURL(link.value.url, { margin: 1, width: 240 })
  } catch {
    failed.value = true
  }
}
onMounted(load)

async function share() {
  if (!link.value) return
  const { url } = link.value
  try {
    await Share.share({ url, text: `Присоединяйся к списку «${props.groupName}»`, dialogTitle: 'Пригласить в группу' })
  } catch (e) {
    if (/cancel/i.test(String((e as Error)?.message))) return
    // No share sheet (browser, old WebView): hand over the link through the clipboard instead.
    try {
      await navigator.clipboard.writeText(url)
      ui.snackbar = { text: 'Ссылка скопирована' }
    } catch {
      ui.snackbar = { text: 'Не удалось поделиться ссылкой' }
    }
  }
}

async function sendEmail() {
  const to = email.value.trim()
  if (!to) return
  busy.value = true
  emailNote.value = ''
  try {
    await sendEmailInvite(props.groupId, to)
    emailNote.value = `Приглашение отправлено на ${to}`
    emailError.value = false
    email.value = ''
  } catch {
    emailNote.value = 'Не удалось отправить. Проверь адрес и связь.'
    emailError.value = true
  } finally {
    busy.value = false
  }
}

async function revoke() {
  if (!link.value || !window.confirm('Отозвать ссылку? Старая ссылка и QR перестанут работать.')) return
  busy.value = true
  try {
    await revokeInvite(link.value.token)
    ui.snackbar = { text: 'Ссылка отозвана' }
    emit('close')
  } catch {
    ui.snackbar = { text: 'Не удалось отозвать ссылку. Нужна связь.' }
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="scrim" @click.self="emit('close')">
    <div class="sheet" role="dialog" aria-label="Пригласить">
      <h2>Пригласить в «{{ groupName }}»</h2>

      <p v-if="failed" class="error">
        Не удалось получить ссылку. Нужна связь. <button type="button" class="link" @click="load">Повторить</button>
      </p>
      <template v-else-if="link">
        <img class="qr" :src="qr" alt="QR-код приглашения" width="240" height="240" />
        <p class="url">{{ link.url }}</p>
        <button type="button" class="primary share" @click="share">Поделиться ссылкой</button>
        <button v-if="isOwner" type="button" class="link danger revoke" :disabled="busy" @click="revoke">Отозвать ссылку</button>
      </template>
      <p v-else class="hint">Готовлю ссылку…</p>

      <form @submit.prevent="sendEmail">
        <label for="inv-email">Пригласить по почте</label>
        <div class="row">
          <input id="inv-email" v-model="email" type="email" inputmode="email" autocomplete="off" placeholder="Почта" />
          <button type="submit" :disabled="busy || !email.trim()">Отправить</button>
        </div>
        <p v-if="emailNote" :class="emailError ? 'error' : 'hint'" role="status">{{ emailNote }}</p>
      </form>
    </div>
  </div>
</template>

<style scoped>
.scrim { position: fixed; inset: 0; z-index: 20; background: rgba(0, 0, 0, 0.3); display: flex; align-items: flex-end; }
.sheet { width: 100%; max-height: 92dvh; overflow-y: auto; box-sizing: border-box; background: #fff; border-radius: 16px 16px 0 0; padding: 16px 20px calc(16px + env(safe-area-inset-bottom)); display: grid; gap: 12px; justify-items: center; }
h2 { margin: 0; font-size: 17px; justify-self: start; }
.qr { border-radius: 8px; }
.url { margin: 0; font-size: 12px; color: #666; word-break: break-all; text-align: center; }
form { width: 100%; display: grid; gap: 6px; }
label { font-size: 13px; color: #666; }
.row { display: flex; gap: 8px; }
input, button { font: inherit; padding: 11px 12px; border-radius: 10px; }
input { flex: 1; min-width: 0; border: 1px solid #d0d0d8; }
button { border: none; background: #e7e7ec; }
button.primary { width: 100%; background: #3651d4; color: #fff; }
button.link { background: none; padding: 4px 8px; color: #3651d4; }
button.danger { color: #c0392b; }
button:disabled { opacity: 0.5; }
.hint { margin: 0; color: #555; font-size: 13px; }
.error { margin: 0; color: #b00020; font-size: 13px; }
</style>
