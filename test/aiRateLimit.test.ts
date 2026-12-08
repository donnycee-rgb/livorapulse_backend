import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AI_DAILY_LIMIT, AI_HOURLY_LIMIT, consumeAiChatQuota } from '../src/services/RateLimitService'
import { __resetCountersForTests, __setCounterRedisForTests } from '../src/utils/counters'

const start = new Date('2026-12-09T08:00:00Z')
const oneHour = 60 * 60 * 1000

beforeEach(() => {
  __resetCountersForTests()
  vi.useFakeTimers()
  vi.setSystemTime(start)
})

afterEach(() => {
  __resetCountersForTests()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const allowed = async (userId: string, times: number) => {
  for (let i = 0; i < times; i++) await consumeAiChatQuota(userId)
}

describe('AI coach per-user limit', () => {
  it('allows the 20th request in an hour and rejects the 21st', async () => {
    await allowed('user-1', AI_HOURLY_LIMIT)
    await expect(consumeAiChatQuota('user-1')).rejects.toMatchObject({
      code: 'AI_RATE_LIMITED',
      statusCode: 429,
    })
  })

  it('keeps separate counters for different users', async () => {
    await allowed('user-1', AI_HOURLY_LIMIT)
    await expect(consumeAiChatQuota('user-1')).rejects.toMatchObject({ statusCode: 429 })
    await expect(consumeAiChatQuota('user-2')).resolves.toBeUndefined()
  })

  it('resets when the hour bucket changes, and enforces the daily cap', async () => {
    // Three full hours exhaust the 60/day allowance.
    for (let hour = 0; hour < 3; hour++) {
      await allowed('user-1', AI_HOURLY_LIMIT)
      vi.advanceTimersByTime(oneHour)
    }
    expect(AI_DAILY_LIMIT).toBe(AI_HOURLY_LIMIT * 3)
    await expect(consumeAiChatQuota('user-1')).rejects.toMatchObject({ code: 'AI_RATE_LIMITED', statusCode: 429 })

    // A new day starts a new bucket.
    vi.advanceTimersByTime(24 * oneHour)
    await expect(consumeAiChatQuota('user-1')).resolves.toBeUndefined()
  })

  it('falls back to the in-memory counter when Redis is down', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    __setCounterRedisForTests({
      incr: async () => { throw new Error('connection refused') },
      expire: async () => 1,
      get: async () => { throw new Error('connection refused') },
      del: async () => 1,
    })

    await allowed('user-1', AI_HOURLY_LIMIT)
    await expect(consumeAiChatQuota('user-1')).rejects.toMatchObject({ statusCode: 429 })
    expect(warn).toHaveBeenCalled()
  })
})
