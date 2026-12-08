import type { FastifyInstance } from 'fastify'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildApp } from '../../src/App'
import { prisma } from '../../src/db/prisma'
import { __resetCountersForTests } from '../../src/utils/counters'
import { hashPassword } from '../../src/utils/hash'

// The real login route: five wrong passwords lock one address, a sixth is 429,
// and a different address on the same IP still signs in.

const run = `${Date.now()}`
const password = 'correct-horse-battery'
let app: FastifyInstance
let existing: { id: string; email: string }
let other: { id: string; email: string }

const login = (email: string, candidate: string, ipAddress: string) =>
  app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-forwarded-for': ipAddress },
    payload: { email, password: candidate },
  })

beforeAll(async () => {
  // Keep bcrypt quick in tests; the stored hash carries its own cost.
  process.env.BCRYPT_ROUNDS = '4'
  app = await buildApp()
  existing = await prisma.user.create({
    data: {
      name: 'Existing',
      email: `existing-${run}@example.test`,
      passwordHash: await hashPassword(password),
      emailVerifiedAt: new Date(),
    },
    select: { id: true, email: true },
  })
  other = await prisma.user.create({
    data: {
      name: 'Other',
      email: `other-${run}@example.test`,
      passwordHash: await hashPassword(password),
      emailVerifiedAt: new Date(),
    },
    select: { id: true, email: true },
  })
})

beforeEach(() => {
  __resetCountersForTests()
})

afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [existing.id, other.id] } } })
  await app.close()
  await prisma.$disconnect()
})

describe('login throttling', () => {
  it('locks the sixth attempt for one address only', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await login(existing.email, 'wrong-password', '198.51.100.1')).statusCode).toBe(401)
    }

    const sixth = await login(existing.email, 'wrong-password', '198.51.100.1')
    expect(sixth.statusCode).toBe(429)
    expect(sixth.json().error.code).toBe('RATE_LIMITED')

    // A locked address cannot discover that it typed the right password.
    expect((await login(existing.email, password, '198.51.100.1')).statusCode).toBe(429)

    // Another person behind the same IP is unaffected.
    expect((await login(other.email, password, '198.51.100.1')).statusCode).toBe(200)
  })

  it('clears the failure count after a successful sign-in', async () => {
    for (let i = 0; i < 4; i++) {
      expect((await login(existing.email, 'wrong-password', '198.51.100.2')).statusCode).toBe(401)
    }
    expect((await login(existing.email, password, '198.51.100.2')).statusCode).toBe(200)

    for (let i = 0; i < 5; i++) {
      expect((await login(existing.email, 'wrong-password', '198.51.100.2')).statusCode).toBe(401)
    }
    expect((await login(existing.email, 'wrong-password', '198.51.100.2')).statusCode).toBe(429)
  })

  it('counts failures for an unknown address the same way', async () => {
    const unknown = `nobody-${run}@example.test`
    for (let i = 0; i < 5; i++) {
      const res = await login(unknown, 'wrong-password', '198.51.100.3')
      expect(res.statusCode).toBe(401)
      expect(res.json().error.message).toBe('Invalid email or password')
    }
    expect((await login(unknown, 'wrong-password', '198.51.100.3')).statusCode).toBe(429)
    // The real account is not affected by another address being locked.
    expect((await login(other.email, password, '198.51.100.3')).statusCode).toBe(200)
  })
})
