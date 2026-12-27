import { expect, test } from 'bun:test'
import { timeAgo } from './index.ts'

test('timeAgo uses the largest unit that fits', () => {
  const now = new Date('2026-01-31T12:00:00Z')
  const ago = (seconds: number) => timeAgo(now.getTime() - seconds * 1000, now)
  expect([0, 59, 60, 3599, 7200, 86_400, 864_000, 3_000_000, 70_000_000].map(ago)).toEqual([
    'now',
    '59 seconds ago',
    '1 minute ago',
    '59 minutes ago',
    '2 hours ago',
    'yesterday',
    'last week',
    'last month',
    '2 years ago',
  ])
  expect(ago(-300)).toBe('in 5 minutes')
  expect(timeAgo('2026-01-31T11:00:00Z', now)).toBe('1 hour ago')
  expect(() => timeAgo('nope')).toThrow('Invalid date: nope')
})
