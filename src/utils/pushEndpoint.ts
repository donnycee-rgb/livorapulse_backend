import { URL } from 'node:url'

// ─── Where a Web Push subscription may point ────────────────────────────────
// A subscription endpoint is a URL the server will later POST to. Without a
// list, a signed-in user could store an internal address (cloud metadata,
// localhost, an intranet host) and turn the reminder job into a request
// forwarder. Real browsers only ever give endpoints from their own push
// service, so allow those and nothing else.
//
// Extend this list when a browser maker adds a new push host. An entry that
// starts with "*." matches that domain and every subdomain, but only on a dot
// boundary: "*.notify.windows.com" matches "abc.notify.windows.com" and
// "a.b.notify.windows.com", not "evilnotify.windows.com.attacker.net".
const ALLOWED_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'web.push.apple.com',
  '*.push.apple.com',
  '*.notify.windows.com',
] as const

function hostMatches(hostname: string, pattern: string): boolean {
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1) // ".push.apple.com"
    return hostname.endsWith(suffix) && hostname.length > suffix.length
  }
  return hostname === pattern
}

/**
 * True when a stored notification endpoint is safe for the server to call.
 * Rules: HTTPS only, no credentials in the URL, the default port (443) only,
 * and a hostname on the browser push services' allowlist.
 */
export function isAllowedPushEndpoint(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }

  if (url.protocol !== 'https:') return false
  if (url.username || url.password) return false
  // URL normalises an explicit :443 to an empty port, so anything left here
  // is a non-default port.
  if (url.port && url.port !== '443') return false

  const hostname = url.hostname.toLowerCase()
  return ALLOWED_PUSH_HOSTS.some((pattern) => hostMatches(hostname, pattern))
}
