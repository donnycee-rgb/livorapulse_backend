import { prisma } from '../db/prisma'
import { normalizeEmail } from './normalizeEmail'

// ─── Email addresses ────────────────────────────────────────────────────────
// The normalization itself lives in normalizeEmail.ts, so callers that only
// need it do not load the database client.
export { normalizeEmail }

/**
 * The id of the account with this email, ignoring capitals and spaces.
 * Exact match first (every email stored since lowercasing began); then a
 * case-insensitive match for an older address that couldn't be lowercased
 * because another account has the same address in different capitals.
 */
export async function findUserIdByEmail(email: string): Promise<string | null> {
  const normalized = normalizeEmail(email)
  const exact = await prisma.user.findUnique({ where: { email: normalized }, select: { id: true } })
  if (exact) return exact.id
  const loose = await prisma.user.findFirst({
    where: { email: { equals: normalized, mode: 'insensitive' } },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  })
  return loose?.id ?? null
}
