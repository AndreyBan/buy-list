// Stand-in for Nuxt's `#imports` in unit tests that load app/lib/session.ts for real.
export const useRuntimeConfig = () => ({ public: { n8nAppUrl: 'http://n8n.test/app', pbUrl: 'http://pb.test' } })
