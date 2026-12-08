import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  assertLoginAllowed,
  clearLoginFailures,
  consumeForgotPassword,
  enforceRegisterIpLimit,
  FORGOT_MAX_PER_HOUR,
  LOGIN_MAX_FAILURES,
  LOGIN_FAILURE_WINDOW_SEC,
  recordLoginFailure,
  REGISTER_MAX_PER_IP_PER_HOUR,
} from '../src/services/RateLimitService'
import { __resetCountersForTests } from '../src/utils/counters'

const start = new Date('2026-12-09T08:00:00Z')

beforeEach(() => {
  __resetCountersForTests()
  vi.useFakeTimers()
  vi.setSystemTime(start)
})

afterEach(() => {
  __resetCountersForTests()
  vi.useRealTimers()
})

describe('per-account sign-in throttle', () => {
  it('locks one address after 5 wrong passwords, not another address', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      await expect(assertLoginAllowed('Amina@Example.com')).resolves.toBeUndefined()
      await recordLoginFailure('Amina@Example.com')
    }
    // The same address, however it is typed, is now locked.
    await expect(assertLoginAllowed('  amina@example.com ')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      statusCode: 429,
    })
    // Someone else on the same shared IP is unaffected.
    await expect(assertLoginAllowed('other@example.com')).resolves.toBeUndefined()
  })

  it('unlocks when the 15-minute window passes', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await recordLoginFailure('amina@example.com')
    await expect(assertLoginAllowed('amina@example.com')).rejects.toMatchObject({ statusCode: 429 })
    vi.advanceTimersByTime(LOGIN_FAILURE_WINDOW_SEC * 1000 + 1000)
    await expect(assertLoginAllowed('amina@example.com')).resolves.toBeUndefined()
  })

  it('clears the failures after a successful sign-in', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) await recordLoginFailure('amina@example.com')
    await clearLoginFailures('AMINA@example.com')
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      await expect(assertLoginAllowed('amina@example.com')).resolves.toBeUndefined()
      await recordLoginFailure('amina@example.com')
    }
    // Still exactly at the limit; the cleared history was not counted.
    await expect(assertLoginAllowed('amina@example.com')).rejects.toMatchObject({ statusCode: 429 })
  })
})

describe('forgot-password email throttle', () => {
  it('sends at most three emails an hour for one normalized address', async () => {
    for (let i = 0; i < FORGOT_MAX_PER_HOUR; i++) {
      await expect(consumeForgotPassword('Amina@Example.com')).resolves.toBe(true)
    }
    await expect(consumeForgotPassword(' amina@example.com ')).resolves.toBe(false)
    // Another address is unaffected.
    await expect(consumeForgotPassword('other@example.com')).resolves.toBe(true)
  })

  it('resets after an hour', async () => {
    for (let i = 0; i < FORGOT_MAX_PER_HOUR; i++) await consumeForgotPassword('amina@example.com')
    await expect(consumeForgotPassword('amina@example.com')).resolves.toBe(false)
    vi.advanceTimersByTime(60 * 60 * 1000 + 1000)
    await expect(consumeForgotPassword('amina@example.com')).resolves.toBe(true)
  })
})

describe('registration per-IP throttle', () => {
  it('allows three an hour from one IP, then asks for a pause', async () => {
    for (let i = 0; i < REGISTER_MAX_PER_IP_PER_HOUR; i++) {
      await expect(enforceRegisterIpLimit('203.0.113.10')).resolves.toBeUndefined()
    }
    await expect(enforceRegisterIpLimit('203.0.113.10')).rejects.toMatchObject({ statusCode: 429 })
    await expect(enforceRegisterIpLimit('203.0.113.11')).resolves.toBeUndefined()
  })
})
