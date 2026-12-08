import { incrementCounter, readCounter, clearCounter } from '../utils/counters'
import { normalizeEmail } from '../utils/normalizeEmail'
import { AppError } from '../utils/response'

// ─── Per-account and per-user limits ────────────────────────────────────────
// The route-level @fastify/rate-limit still protects each IP, but many people
// in Kenya share one mobile-network IP. These limits are keyed by the account
// (or user id) instead, so one person's mistakes or one heavy AI user cannot
// lock out their neighbours.

// AI coach: it spends real money, so cap both the burst and the day.
export const AI_HOURLY_LIMIT = 20
export const AI_DAILY_LIMIT = 60
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

const AI_LIMIT_MESSAGE = "You've reached the coach limit for now. Try again in a while."

/** Count one coach message. Throws before any database or Anthropic work when over a limit. */
export async function consumeAiChatQuota(userId: string): Promise<void> {
  const now = Date.now()
  const hourBucket = Math.floor(now / HOUR_MS)
  const dayBucket = Math.floor(now / DAY_MS)

  // Only allowed hourly requests spend the daily allowance, so a burst that
  // hits the hourly cap does not accidentally use up the whole day.
  const hourly = await incrementCounter(`ai:chat:hour:${userId}:${hourBucket}`, Math.ceil(HOUR_MS / 1000) + 60)
  if (hourly > AI_HOURLY_LIMIT) throw new AppError('AI_RATE_LIMITED', AI_LIMIT_MESSAGE, 429)

  const daily = await incrementCounter(`ai:chat:day:${userId}:${dayBucket}`, Math.ceil(DAY_MS / 1000) + 60)
  if (daily > AI_DAILY_LIMIT) throw new AppError('AI_RATE_LIMITED', AI_LIMIT_MESSAGE, 429)
}

// Sign-in: five wrong passwords for one address locks that address only.
export const LOGIN_MAX_FAILURES = 5
export const LOGIN_FAILURE_WINDOW_SEC = 15 * 60
const loginFailureKey = (email: string) => `auth:login:fail:${normalizeEmail(email)}`

/** Throws the same 429 whether or not an account exists for this address. */
export async function assertLoginAllowed(email: string): Promise<void> {
  const failures = await readCounter(loginFailureKey(email))
  if (failures >= LOGIN_MAX_FAILURES) {
    throw new AppError('RATE_LIMITED', 'Too many sign-in attempts. Please wait 15 minutes and try again.', 429)
  }
}

export async function recordLoginFailure(email: string): Promise<void> {
  await incrementCounter(loginFailureKey(email), LOGIN_FAILURE_WINDOW_SEC)
}

export async function clearLoginFailures(email: string): Promise<void> {
  await clearCounter(loginFailureKey(email))
}

// Password reset: at most three emails an hour for one address. The caller
// answers with the generic success message either way, so this never reveals
// whether the address has an account.
export const FORGOT_MAX_PER_HOUR = 3
export const FORGOT_WINDOW_SEC = 60 * 60
const forgotKey = (email: string) => `auth:forgot:email:${normalizeEmail(email)}`

/** True when an email should be sent; false when this address is over its hourly limit. */
export async function consumeForgotPassword(email: string): Promise<boolean> {
  const count = await incrementCounter(forgotKey(email), FORGOT_WINDOW_SEC)
  return count <= FORGOT_MAX_PER_HOUR
}

// Registration: three new accounts an hour from one IP. The route-level IP
// limit is much looser (30/15 min); this is the stricter abuse guard.
export const REGISTER_MAX_PER_IP_PER_HOUR = 3
export const REGISTER_WINDOW_SEC = 60 * 60

export async function enforceRegisterIpLimit(ip: string): Promise<void> {
  const count = await incrementCounter(`auth:register:ip:${ip}`, REGISTER_WINDOW_SEC)
  if (count > REGISTER_MAX_PER_IP_PER_HOUR) {
    throw new AppError('RATE_LIMITED', 'Too many accounts created from this network. Please try again later.', 429)
  }
}
