import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import jwt from 'jsonwebtoken'
import { signAccessToken, signRefreshToken, verifyAccessToken, verifyRefreshToken } from '../src/utils/jwt'

const payload = { id: 'user-1', email: 'a@example.test' }
const header = (alg: string) => Buffer.from(JSON.stringify({ alg, typ: 'JWT' })).toString('base64url')
const body = Buffer.from(JSON.stringify({ ...payload, iat: 1 })).toString('base64url')
const noneToken = `${header('none')}.${body}.`

beforeEach(() => {
  vi.stubEnv('JWT_ACCESS_SECRET', 'access-secret')
  vi.stubEnv('JWT_REFRESH_SECRET', 'refresh-secret')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('JWT algorithm pinning', () => {
  it('still accepts ordinary HS256 tokens', () => {
    expect(verifyAccessToken(signAccessToken(payload))).toMatchObject(payload)
    expect(verifyRefreshToken(signRefreshToken(payload))).toMatchObject(payload)
  })

  it('rejects an unsigned "alg: none" token', () => {
    expect(() => verifyAccessToken(noneToken)).toThrow()
    expect(() => verifyRefreshToken(noneToken)).toThrow()
  })

  it('rejects a token signed with a different algorithm', () => {
    const hs384 = jwt.sign(payload, 'access-secret', { algorithm: 'HS384' })
    expect(() => verifyAccessToken(hs384)).toThrow()

    const hs512 = jwt.sign(payload, 'refresh-secret', { algorithm: 'HS512' })
    expect(() => verifyRefreshToken(hs512)).toThrow()
  })
})
