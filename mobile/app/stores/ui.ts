import { ref } from 'vue'
import { defineStore } from 'pinia'
import type { ListName } from '../lib/prefs'

export type SnackbarState = { text: string; actionLabel?: string; onAction?: () => void } | null

export const useUi = defineStore('ui', () => {
  const currentGroup = ref<string | null>(null)
  const currentList = ref<ListName>('shopping')
  /** Set when the server rejected our token; the app shows the login screen. The local queue is kept. */
  const needLogin = ref(false)
  const snackbar = ref<SnackbarState>(null)
  return { currentGroup, currentList, needLogin, snackbar }
})
