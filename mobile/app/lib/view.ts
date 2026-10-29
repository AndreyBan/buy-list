import { CATEGORIES, categoryIndex } from './categories'

export type Item = {
  id: string
  group: string
  list: 'shopping' | 'todo'
  text: string
  qty: string
  category: string
  done: boolean
  done_by: string
  done_at: string
  created_by: string
  source: 'text' | 'voice' | 'alice'
  deleted: boolean
  created: string
  updated: string
}

export type Section = { title: string | null; items: Item[] }

const byCreated = (a: Item, b: Item) =>
  a.created < b.created ? -1 : a.created > b.created ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0

/**
 * Groups one list's items into display sections.
 * Done items are dropped from the sections (and counted in hiddenDone) when hideDone is set,
 * otherwise they stay in place.
 */
export function buildSections(
  items: Item[],
  list: 'shopping' | 'todo',
  opts: { hideDone: boolean },
): { sections: Section[]; hiddenDone: number; undone: number } {
  const live = items.filter((i) => !i.deleted && i.list === list)
  const undone = live.filter((i) => !i.done).length
  const hiddenDone = opts.hideDone ? live.length - undone : 0
  const shown = (opts.hideDone ? live.filter((i) => !i.done) : live).sort(byCreated)

  if (list === 'todo') {
    return { sections: shown.length ? [{ title: null, items: shown }] : [], hiddenDone, undone }
  }

  const buckets = new Map<number, Item[]>()
  for (const it of shown) {
    const k = categoryIndex(it.category)
    const bucket = buckets.get(k)
    if (bucket) bucket.push(it)
    else buckets.set(k, [it])
  }
  const sections = [...buckets.keys()]
    .sort((a, b) => a - b)
    .map((k) => ({ title: CATEGORIES[k]!, items: buckets.get(k)! }))
  return { sections, hiddenDone, undone }
}
