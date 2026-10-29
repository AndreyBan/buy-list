/** Shopping categories in display order; must match server/pb_hooks/lib/util.js. */
export const CATEGORIES: readonly string[] = [
  'Овощи и фрукты',
  'Молочное и яйца',
  'Мясо и рыба',
  'Хлеб и выпечка',
  'Бакалея',
  'Напитки',
  'Замороженное',
  'Сладкое и снеки',
  'Бытовая химия',
  'Гигиена',
  'Аптека',
  'Для дома',
  'Другое',
]

const OTHER = CATEGORIES.length - 1

/** Sort index of a category; missing or unknown categories fall into «Другое». */
export function categoryIndex(c: string | null | undefined): number {
  const i = c ? CATEGORIES.indexOf(c) : -1
  return i === -1 ? OTHER : i
}
