import Redis from 'ioredis'

// ─── Dedicated connection for rate-limit counters ──────────────────────────
// Login throttling and the AI coach must keep working if Redis is slow or
// down. This connection therefore fails fast instead of queueing commands
// forever, and every caller has an in-memory fallback.
//
// Tests (NODE_ENV=test) deliberately stay in memory: they must not need a
// running Redis, and the database suite already uses REDIS_URL for unrelated
// modules. Production and development use Redis when REDIS_URL is set.

let client: Redis | null | undefined
let loggedError = false

export function useRedisLimits(): boolean {
  return Boolean(process.env.REDIS_URL) && process.env.NODE_ENV !== 'test'
}

/** The shared limiter connection, or null when Redis is not configured. */
export function limitRedis(): Redis | null {
  if (!useRedisLimits()) return null
  if (client === undefined) {
    client = new Redis(process.env.REDIS_URL as string, {
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      enableReadyCheck: false,
      // A command issued before the socket is ready fails immediately rather
      // than sitting in a queue while someone waits to log in.
      enableOfflineQueue: false,
    })
    client.on('error', (err: Error) => {
      if (!loggedError) {
        loggedError = true
        console.error('[Limits Redis] Connection error:', err.message)
      }
    })
  }
  return client
}

export function closeLimitRedis(): void {
  client?.disconnect()
  client = undefined
}
