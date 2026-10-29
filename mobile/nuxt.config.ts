export default defineNuxtConfig({
  compatibilityDate: '2026-10-29',
  ssr: false,
  modules: ['@pinia/nuxt'],
  devtools: { enabled: false },
  runtimeConfig: {
    public: {
      pbUrl: '', // NUXT_PUBLIC_PB_URL
      n8nAppUrl: '', // NUXT_PUBLIC_N8N_APP_URL
    },
  },
})
