// Emails are stored in lowercase, so "John@Example.com" and "john@example.com"
// are the same account however they are typed (phones often capitalise the
// first letter). Kept in its own module so callers that only need to normalize
// an address do not load the database client.
export const normalizeEmail = (email: string): string => email.trim().toLowerCase()
