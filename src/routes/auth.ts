import { FastifyInstance, preValidationHookHandler } from 'fastify'
import FastifyPassport from '@fastify/passport'
import { validate } from '../middleware/validate'
import { authenticate } from '../middleware/authenticate'
import {
  registerSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  forgotPasswordSchema,
  exchangeCodeSchema,
  verifyEmailSchema,
  resetPasswordSchema,
} from '../schemas/auth.schema'
import * as AuthService from '../services/AuthService'
import { frontendUrl } from '../utils/frontendUrl'
import { AppError } from '../utils/response'
import {
  assertLoginAllowed,
  clearLoginFailures,
  consumeForgotPassword,
  enforceRegisterIpLimit,
  recordLoginFailure,
} from '../services/RateLimitService'

// Per-IP limits. Shared mobile-network IPs (many people behind one NAT) need
// enough headroom for ordinary mistakes; the per-account limits below do the
// stricter work. /exchange keeps its tighter existing limit.
const credentialsRateLimit = { config: { rateLimit: { max: 30, timeWindow: '15 minutes' } } }
const recoveryRateLimit = { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }

export async function authRoutes(app: FastifyInstance): Promise<void> {
  // @fastify/passport types authenticate() as a route handler; it is an async
  // (request, reply) function, which is what a preValidation hook is.
  const googleSignIn = FastifyPassport.authenticate('google', {
    scope: ['profile', 'email'],
  }) as unknown as preValidationHookHandler
  const googleCallback = FastifyPassport.authenticate('google', {
    failureRedirect: `${frontendUrl()}/login?error=oauth_failed`,
  }) as unknown as preValidationHookHandler

  // POST /api/auth/register
  app.post('/register', credentialsRateLimit, async (request, reply) => {
    const body = validate(registerSchema, request.body)
    await enforceRegisterIpLimit(request.ip)
    const result = await AuthService.register(body)
    return reply.status(201).send({ success: true, ...result })
  })

  // POST /api/auth/login
  app.post('/login', credentialsRateLimit, async (request, reply) => {
    const body = validate(loginSchema, request.body)
    // The same answer whether or not this address has an account: a locked
    // address never reveals that its password was right.
    await assertLoginAllowed(body.email)
    let result: AuthService.AuthResult
    try {
      result = await AuthService.login(body)
    } catch (err) {
      if (err instanceof AppError && err.code === 'UNAUTHORIZED') {
        await recordLoginFailure(body.email)
      }
      throw err
    }
    await clearLoginFailures(body.email)
    return reply.send({ success: true, ...result })
  })

  // POST /api/auth/logout
  // The refresh token is the credential here: by the time someone logs out
  // their 15-minute access token has often expired, and requiring it meant
  // the refresh token was never revoked.
  app.post('/logout', async (request, reply) => {
    const body = validate(logoutSchema, request.body)
    await AuthService.logout(body.refreshToken)
    return reply.send({ success: true, message: 'Logged out' })
  })

  // POST /api/auth/refresh
  app.post('/refresh', async (request, reply) => {
    const body = validate(refreshSchema, request.body)
    const tokens = await AuthService.refresh(body.refreshToken)
    return reply.send({ success: true, ...tokens })
  })

  // POST /api/auth/exchange — swap the one-time code from Google sign-in for tokens
  app.post('/exchange', { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const { code } = validate(exchangeCodeSchema, request.body)
    const tokens = await AuthService.exchangeLoginCode(code)
    return reply.send({ success: true, ...tokens })
  })

  // GET /api/auth/me
  app.get('/me', { preHandler: authenticate }, async (request, reply) => {
    const user = await AuthService.getMe(request.user!.id)
    return reply.send({ success: true, data: user })
  })

  // POST /api/auth/verify-email — the 6-digit code from the sign-up email
  app.post('/verify-email', { preHandler: authenticate, config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } }, async (request, reply) => {
    const { code } = validate(verifyEmailSchema, request.body)
    await AuthService.verifyEmailCode(request.user!.id, code)
    return reply.send({ success: true, data: { verified: true } })
  })

  // POST /api/auth/resend-verification — a new code (one a minute, five an hour)
  app.post('/resend-verification', { preHandler: authenticate }, async (request, reply) => {
    await AuthService.sendVerificationCode(request.user!.id)
    return reply.send({ success: true, data: { sent: true } })
  })

  // POST /api/auth/reset-password — new password from an emailed link
  app.post('/reset-password', recoveryRateLimit, async (request, reply) => {
    const { token, password } = validate(resetPasswordSchema, request.body)
    await AuthService.resetPassword(token, password)
    return reply.send({ success: true, data: { reset: true } })
  })

  // POST /api/auth/forgot-password — always the same answer, account or not
  app.post('/forgot-password', recoveryRateLimit, async (request, reply) => {
    const body = validate(forgotPasswordSchema, request.body)
    // Three emails an hour per address. When throttled we skip the send but
    // still return the generic success message, so existence never leaks.
    if (await consumeForgotPassword(body.email)) {
      await AuthService.forgotPassword(body.email)
    }
    return reply.send({
      success: true,
      message: 'If that email exists, a reset link has been sent',
    })
  })

  // GET /api/auth/google  — initiates OAuth flow
  app.get(
    '/google',
    { preValidation: googleSignIn },
    async () => {
      // Handler never runs — preValidation redirects to Google
    },
  )

  // GET /api/auth/google/callback
  app.get(
    '/google/callback',
    { preValidation: googleCallback },
    async (request, reply) => {
      const oauthUser = request.user!
      const code = await AuthService.createLoginCode(oauthUser.id, oauthUser.email)
      return reply.redirect(`${frontendUrl()}/dashboard?code=${code}`)
    },
  )
}
