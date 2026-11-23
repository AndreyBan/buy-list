<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { deviceCalendar, type CalendarDestination, type WritableCalendar } from '../lib/deviceCalendar'

const mode = ref<CalendarDestination>()
const calendarId = ref('')
const permitted = ref(false)
const selectedHere = ref(false)
const configured = ref(false)
const options = ref<WritableCalendar[]>()
const chosen = ref('')
const busy = ref(false)
const feedback = ref('')

async function load() {
  try {
    const status = await deviceCalendar.status()
    mode.value = status.mode
    calendarId.value = status.calendarId ?? ''
    permitted.value = status.permitted ?? false
    selectedHere.value = status.selectedHere
    configured.value = status.configured ?? false
  } catch (error) {
    feedback.value = (error as { status?: number })?.status === 404
      ? 'Календарь телефона станет доступен после обновления сервера.'
      : 'Не удалось загрузить настройку календаря.'
  }
}

async function chooseDevice() {
  busy.value = true
  feedback.value = ''
  try {
    const result = await deviceCalendar.list()
    permitted.value = result.permitted
    options.value = result.calendars
    chosen.value = options.value?.find((option) => option.id === calendarId.value)?.id ?? options.value?.[0]?.id ?? ''
    if (!result.permitted) feedback.value = 'Разреши Buy List доступ к календарю в настройках Android.'
    else if (!options.value?.length) feedback.value = 'На телефоне пока нет календаря, доступного для записи.'
  } catch {
    feedback.value = 'Не удалось открыть список календарей телефона.'
  } finally {
    busy.value = false
  }
}

async function save(destination: CalendarDestination) {
  if (busy.value) return
  busy.value = true
  feedback.value = ''
  try {
    if (destination === 'device') {
      await deviceCalendar.choose(chosen.value)
      calendarId.value = chosen.value
      selectedHere.value = true
      configured.value = true
    } else {
      await deviceCalendar.chooseGoogle()
    }
    mode.value = destination
    options.value = undefined
  } catch {
    feedback.value = 'Не удалось сохранить выбор календаря. Попробуй ещё раз.'
  } finally {
    busy.value = false
  }
}

onMounted(load)
</script>

<template>
  <section>
    <h2>Календарь для новых дел</h2>
    <div class="card">
      <p v-if="mode === 'google'" class="selection">Новые дела → Google Календарь</p>
      <p v-else-if="mode === 'device'" class="selection">Новые дела → {{ selectedHere ? 'календарь телефона' : 'календарь другого телефона' }}</p>
      <p v-if="mode === 'device' && selectedHere && (!configured || !permitted)" class="hint">На этом телефоне выбери календарь и разреши доступ.</p>
      <button v-if="mode" data-test="choose-device-calendar" type="button" :disabled="busy" @click="chooseDevice">
        {{ mode === 'device' && selectedHere && calendarId ? 'Сменить календарь телефона' : 'Выбрать календарь телефона' }}
      </button>
      <template v-if="options?.length">
        <label>Календарь телефона
          <select v-model="chosen" :disabled="busy">
            <option v-for="option in options" :key="option.id" :value="option.id">
              {{ option.name }}{{ option.account ? ` · ${option.account}` : '' }}
            </option>
          </select>
        </label>
        <button data-test="save-device-calendar" class="primary" type="button" :disabled="busy || !chosen" @click="save('device')">
          Использовать этот календарь
        </button>
      </template>
      <button v-if="mode === 'device'" data-test="choose-google-calendar" type="button" :disabled="busy" @click="save('google')">
        Использовать Google Календарь
      </button>
      <p v-if="feedback" class="hint" role="status">{{ feedback }}</p>
    </div>
  </section>
</template>

<style scoped>
h2 { margin: 0 0 6px; font-size: 13px; font-weight: 600; color: #666; }
.card { background: #fff; border-radius: 12px; padding: 14px; display: grid; gap: 10px; }
p { margin: 0; }
.selection { font-weight: 600; }
.hint { color: #555; }
label { display: grid; gap: 6px; }
select { min-width: 0; width: 100%; box-sizing: border-box; font: inherit; padding: 10px; border-radius: 10px; border: 1px solid #ccc; background: #fff; }
button { font: inherit; padding: 12px; border: 0; border-radius: 10px; background: #e7e7ec; color: #1d1d1f; width: 100%; }
.primary { background: #3651d4; color: #fff; }
</style>
