import type Redis from 'ioredis'
import { limitRedis } from '../db/limitRedis'

// ─── Small fixed-window counters ────────────────────────────────────────────
// Used for per-user AI quotas, login failures, password-reset emails and the
// daily email cap. Redis is shared between instances; when it is missing or
// unhealthy the same counters live in this process so the happy path keeps
// working. A Redis failure never becomes a 500.

export type CounterRedis = Pick<Redis, 'incr' | 'expire' | 'get' | 'del'>

interface MemoryEntry {
  count: number
  expiresAt: number
}

const memory = new Map<string, MemoryEntry>()
const REDIS_TIMEOUT_MS = 750

/** Tests can inject a fake connection, or null to force the memory store. */
let redisOverride: CounterRedis | null | undefined
let redisWarned = false

function redisClient(): CounterRedis | null {
  if (redisOverride !== undefined) return redisOverride
  return limitRedis()
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Redis command timed out')), REDIS_TIMEOUT_MS)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

function warnOnce(err: unknown): void {
  if (redisWarned) return
  redisWarned = true
  console.warn('[Limits] Redis unavailable, using in-memory counters:', (err as Error).message)
}

function memoryIncrement(key: string, windowSec: number): number {
  const now = Date.now()
  const entry = memory.get(key)
  if (!entry || entry.expiresAt <= now) {
    memory.set(key, { count: 1, expiresAt: now + windowSec * 1000 })
    return 1
  }
  entry.count += 1
  return entry.count
}

function memoryRead(key: string): number {
  const entry = memory.get(key)
  if (!entry || entry.expiresAt <= Date.now()) return 0
  return entry.count
}

/** Increment a counter, starting its window on the first increment. */
export async function incrementCounter(key: string, windowSec: number): Promise<number> {
  const client = redisClient()
  if (client) {
    try {
      const count = await withTimeout(client.incr(key))
      if (count === 1) await withTimeout(client.expire(key, windowSec))
      return count
    } catch (err) {
      warnOnce(err)
    }
  }
  return memoryIncrement(key, windowSec)
}

/** Read a counter without changing it. */
export async function readCounter(key: string): Promise<number> {
  const client = redisClient()
  if (client) {
    try {
      return Number(await withTimeout(client.get(key))) || 0
    } catch (err) {
      warnOnce(err)
    }
  }
  return memoryRead(key)
}

/** Reset a counter (for example, after a successful login). */
export async function clearCounter(key: string): Promise<void> {
  memory.delete(key)
  const client = redisClient()
  if (client) {
    try {
      await withTimeout(client.del(key))
    } catch (err) {
      warnOnce(err)
    }
  }
}

// ─── Test helpers ───────────────────────────────────────────────────────────

export function __setCounterRedisForTests(redis: CounterRedis | null | undefined): void {
  redisOverride = redis
  redisWarned = false
}

export function __resetCountersForTests(): void {
  memory.clear()
  redisOverride = undefined
  redisWarned = false
}
