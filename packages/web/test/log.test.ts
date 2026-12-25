import { describe, expect, it } from 'vitest'
import { createLogger, redact } from '../src/index.ts'

describe('redact', () => {
  it('hides values of secret-looking keys at any depth', () => {
    expect(redact({ user: 'ala', client_secret: 's', nested: { id_token: 't', Cookie: 'c', list: [{ code: 'x' }] } }))
      .toEqual({ user: 'ala', client_secret: '[redacted]', nested: { id_token: '[redacted]', Cookie: '[redacted]', list: [{ code: '[redacted]' }] } })
  })

  it('removes query strings from URLs inside text', () => {
    expect(redact('GET https://konto.test/interaction/x/google?state=abc&code=def failed'))
      .toBe('GET https://konto.test/interaction/x/google?[redacted] failed')
    expect(redact('see "https://a.test/cb?code=1#top" and https://b.test/x#a?b'))
      .toBe('see "https://a.test/cb?[redacted]#top" and https://b.test/x#a?b')
  })

  it('handles long hostile text quickly', () => {
    const text = 'http://'.repeat(200_000)
    const started = performance.now()
    redact(text)
    expect(performance.now() - started).toBeLessThan(1000)
  })

  it('keeps the name, message and stack of errors, without query strings', () => {
    const out = redact(new TypeError('bad https://a.test/cb?code=1')) as Record<string, unknown>
    expect(out['name']).toBe('TypeError')
    expect(out['message']).toBe('bad https://a.test/cb?[redacted]')
    expect(typeof out['stack']).toBe('string')
  })
})

describe('createLogger', () => {
  it('writes one JSON line per event', () => {
    const lines: string[] = []
    const log = createLogger((line) => { lines.push(line) })
    log.error('login failed', new Error('x'), { ip: '203.0.113.1', authorization: 'Bearer abc' })
    const entry = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
    expect(entry).toMatchObject({ level: 'error', message: 'login failed', ip: '203.0.113.1', authorization: '[redacted]' })
    expect(entry['error']).toMatchObject({ name: 'Error', message: 'x' })
  })
})
