import { onScopeDispose, ref, type Ref } from 'vue'
import { liveQuery } from 'dexie'

/** A Dexie live query as a ref: updated whenever the tables the query read change. Unsubscribes with the scope. */
export function useLive<T>(query: () => Promise<T>, initial: T): Ref<T> {
  const state = ref(initial) as Ref<T>
  const sub = liveQuery(query).subscribe({
    next: (v) => {
      state.value = v
    },
    error: (e) => console.error('live query failed', e),
  })
  onScopeDispose(() => sub.unsubscribe())
  return state
}
