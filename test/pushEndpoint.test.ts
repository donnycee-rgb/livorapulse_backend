import { describe, expect, it } from 'vitest'
import { isAllowedPushEndpoint } from '../src/utils/pushEndpoint'

describe('push endpoint allowlist', () => {
  it('accepts the browser push services', () => {
    for (const url of [
      'https://fcm.googleapis.com/fcm/send/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://web.push.apple.com/QG/abc',
      'https://x.push.apple.com/QG/abc',
      'https://a.b.push.apple.com/QG/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'https://fcm.googleapis.com:443/fcm/send/abc',
    ]) {
      expect(isAllowedPushEndpoint(url), url).toBe(true)
    }
  })

  it('rejects anything that is not HTTPS', () => {
    for (const url of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'ftp://fcm.googleapis.com/fcm/send/abc',
      'not a url',
      '',
    ]) {
      expect(isAllowedPushEndpoint(url), url).toBe(false)
    }
  })

  it('rejects loopback, private and link-local addresses', () => {
    for (const url of [
      'https://localhost/x',
      'https://127.0.0.1/x',
      'https://10.0.0.1/x',
      'https://192.168.1.10/x',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/x',
    ]) {
      expect(isAllowedPushEndpoint(url), url).toBe(false)
    }
  })

  it('rejects lookalike and suffix-extension hosts', () => {
    for (const url of [
      'https://fcm.googleapis.com.evil.com/x',
      'https://evilfcm.googleapis.com/x',
      'https://notify.windows.com.evil.com/x',
      'https://evilnotify.windows.com.attacker.net/x',
      'https://push.apple.com/x', // only web.push.apple.com and *.push.apple.com are listed
    ]) {
      expect(isAllowedPushEndpoint(url), url).toBe(false)
    }
  })

  it('rejects credentials in the URL and non-default ports', () => {
    for (const url of [
      'https://fcm.googleapis.com@evil.com/x',
      'https://user:pass@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://fcm.googleapis.com:80/x',
    ]) {
      expect(isAllowedPushEndpoint(url), url).toBe(false)
    }
  })
})
