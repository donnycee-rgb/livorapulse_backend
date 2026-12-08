import Fastify, { FastifyInstance } from 'fastify'
import helmet from '@fastify/helmet'
import cors from '@fastify/cors'
import rateLimit from '@fastify/rate-limit'
import fastifyCookie from '@fastify/cookie'
import fastifySession from '@fastify/session'
import FastifyPassport from '@fastify/passport'
import { Strategy as GoogleStrategy } from 'passport-google-oauth20'
import { prisma } from './db/prisma'
import { closeLimitRedis, limitRedis } from './db/limitRedis'

import { errorHandler } from './middleware/error'
import { registerIdempotency } from './middleware/idempotency'
import { AppError } from './utils/response'
import { authRoutes } from './routes/auth'
import { userRoutes } from './routes/user'
import { onboardingRoutes } from './routes/onboarding'
import { cycleRoutes } from './routes/cycle'
import { nutritionRoutes } from './routes/nutrition'
import { physicalRoutes } from './routes/physical'
import { digitalRoutes } from './routes/digital'
import { productivityRoutes } from './routes/productivity'
import { moodRoutes } from './routes/mood'
import { ecoRoutes } from './routes/eco'
import { scoreRoutes } from './routes/score'
import { aiRoutes } from './routes/ai'
import { insightRoutes } from './routes/insights'
import { experimentRoutes } from './routes/experiments'
import { sharedSummaryRoutes, summaryRoutes } from './routes/summary'
import { flagRoutes } from './routes/flags'
import { mlRoutes } from './routes/ml'
import { pushRoutes } from './routes/push'
import { frontendUrl } from './utils/frontendUrl'
import { findUserIdByEmail, normalizeEmail } from './utils/email'

/**
 * The secret that signs the Google sign-in session cookie. In production a
 * missing secret stops the server rather than falling back to a value anyone
 * can read in this public repository. Locally a fixed one is fine.
 */
export function sessionSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.SESSION_SECRET
  if (secret && secret.length >= 32) return secret
  if (env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET must be set to a random value of at least 32 characters')
  }
  return 'local-development-session-secret-not-for-production'
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    // Render (and most hosts) put a proxy in front of the app. Trusting it gives
    // the real client IP (so rate limits are per user, not shared by everyone)
    // and the real protocol (so secure cookies work in production).
    trustProxy: true,
    logger: {
      level: process.env.NODE_ENV === 'production' ? 'warn' : 'info',
      transport:
        process.env.NODE_ENV !== 'production'
          ? { target: 'pino-pretty', options: { colorize: true } }
          : undefined,
    },
  })

  await app.register(helmet, { global: true })

  await app.register(cors, {
    origin: frontendUrl(),
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  })

  // The counters live in Redis when it is configured, so a restart or a second
  // instance does not forget them. Without REDIS_URL (or in tests) the plugin
  // keeps its in-memory store. skipOnError lets people sign in during a Redis
  // outage instead of turning the outage into a login outage.
  const rateLimitRedis = limitRedis()
  await app.register(rateLimit, {
    global: true,
    max: 100,
    timeWindow: '1 minute',
    skipOnError: true,
    ...(rateLimitRedis ? { redis: rateLimitRedis } : {}),
    // The plugin throws what this returns, so it must carry a status code:
    // a plain object reached the error handler as an unknown error (a 500).
    errorResponseBuilder: () => new AppError('RATE_LIMITED', 'Too many requests — please slow down.', 429),
  })
  if (rateLimitRedis) {
    app.addHook('onClose', async () => { closeLimitRedis() })
  }

  // ── Cookie + Session (required by @fastify/passport) ──────────────────────
  await app.register(fastifyCookie)
  await app.register(fastifySession, {
    secret: sessionSecret(),
    cookie: {
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      httpOnly: true,
    },
    saveUninitialized: false,
  })

  // ── Passport initialisation ────────────────────────────────────────────────
  await app.register(FastifyPassport.initialize())
  await app.register(FastifyPassport.secureSession())

  // ── Google OAuth Strategy ──────────────────────────────────────────────────
  FastifyPassport.use(
    'google',
    new GoogleStrategy(
      {
        clientID: process.env.GOOGLE_CLIENT_ID!,
        clientSecret: process.env.GOOGLE_CLIENT_SECRET!,
        callbackURL: process.env.GOOGLE_CALLBACK_URL!,
      },
      async (_accessToken, _refreshToken, profile, done) => {
        try {
          const rawEmail = profile.emails?.[0]?.value
          const name = profile.displayName ?? 'User'
          const avatarUrl = profile.photos?.[0]?.value ?? null

          if (!rawEmail) {
            return done(new Error('No email returned from Google'), undefined)
          }
          const email = normalizeEmail(rawEmail)

          // Find or create the user
          const existingId = await findUserIdByEmail(email)
          let user = existingId ? await prisma.user.findUnique({ where: { id: existingId } }) : null

          if (!user) {
            user = await prisma.user.create({
              data: {
                name,
                email,
                avatarUrl,
                // Google users have no password, and Google has confirmed the email
                passwordHash: null,
                emailVerifiedAt: new Date(),
                preferences: { create: {} },
              },
            })
          } else if (!user.emailVerifiedAt) {
            // An unconfirmed account with this email: whoever made it never
            // proved they own the address, but this Google sign-in does. Drop
            // the unconfirmed password and sign out its sessions, so an account
            // set up in someone else's name can't be used to get into theirs.
            const [updated] = await prisma.$transaction([
              prisma.user.update({
                where: { id: user.id },
                data: { emailVerifiedAt: new Date(), passwordHash: null, avatarUrl: user.avatarUrl ?? avatarUrl },
              }),
              prisma.refreshToken.updateMany({ where: { userId: user.id, revoked: false }, data: { revoked: true } }),
            ])
            user = updated
          } else if (avatarUrl && !user.avatarUrl) {
            // Update avatar if not set
            user = await prisma.user.update({
              where: { id: user.id },
              data: { avatarUrl },
            })
          }

          return done(null, user)
        } catch (err) {
          return done(err as Error, undefined)
        }
      },
    ),
  )

  // Passport serialize/deserialize (required even for stateless JWT flow)
  FastifyPassport.registerUserSerializer(async (user: any) => user.id)
  FastifyPassport.registerUserDeserializer(async (id: string) => {
    return prisma.user.findUnique({ where: { id } })
  })

  app.setErrorHandler(errorHandler)
  registerIdempotency(app)

  app.get('/health', async () => ({ status: 'ok', timestamp: new Date().toISOString() }))

  await app.register(authRoutes, { prefix: '/api/auth' })
  await app.register(userRoutes, { prefix: '/api/user' })
  await app.register(onboardingRoutes, { prefix: '/api/user/onboarding' })
  await app.register(cycleRoutes, { prefix: '/api/cycle' })
  await app.register(nutritionRoutes, { prefix: '/api/nutrition' })
  await app.register(physicalRoutes, { prefix: '/api/activity/physical' })
  await app.register(digitalRoutes, { prefix: '/api/activity/digital' })
  await app.register(productivityRoutes, { prefix: '/api/productivity/session' })
  await app.register(moodRoutes, { prefix: '/api/mood' })
  await app.register(ecoRoutes, { prefix: '/api/eco' })
  await app.register(scoreRoutes, { prefix: '/api/score' })
  await app.register(aiRoutes, { prefix: '/api/ai' })
  await app.register(insightRoutes, { prefix: '/api/insights' })
  await app.register(experimentRoutes, { prefix: '/api/experiments' })
  await app.register(summaryRoutes, { prefix: '/api/summary' })
  await app.register(sharedSummaryRoutes, { prefix: '/api/shared/summary' })
  await app.register(flagRoutes, { prefix: '/api/flags' })
  await app.register(mlRoutes, { prefix: '/api/ml' })
  await app.register(pushRoutes, { prefix: '/api/push' })

  return app
}