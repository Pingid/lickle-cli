export type IntoDate = string | number | Date

const UNITS = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['week', 604_800],
  ['day', 86_400],
  ['hour', 3600],
  ['minute', 60],
] as const

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** How long ago a date was, such as "5 minutes ago" or "yesterday". Future dates read "in 5 minutes". */
export const timeAgo = (date: IntoDate, now: IntoDate = Date.now()): string => {
  const seconds = (new Date(date).getTime() - new Date(now).getTime()) / 1000
  if (Number.isNaN(seconds)) throw new RangeError(`Invalid date: ${String(date)}`)
  for (const [unit, size] of UNITS)
    if (Math.abs(seconds) >= size) return relative.format(Math.trunc(seconds / size), unit)
  return relative.format(Math.trunc(seconds), 'second')
}
