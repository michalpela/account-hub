import type { NextFunction, Request, Response } from 'express'
import { describe, expect, it } from 'vitest'
import { sameOriginPost } from '../src/security.ts'

const ORIGIN = 'https://konto.test'

function passes(headers: Record<string, string>): boolean {
  const req = { get: (name: string) => headers[name.toLowerCase()] } as unknown as Request
  let status = 0
  const res = {
    status(code: number) { status = code; return this },
    type() { return this },
    send() { return this },
  } as unknown as Response
  const seen = { next: false }
  sameOriginPost(ORIGIN)(req, res, (() => { seen.next = true }) as NextFunction)
  return seen.next && status === 0
}

describe('same origin posts', () => {
  it('accepts posts from the own origin and refuses other origins', () => {
    expect(passes({ origin: ORIGIN })).toBe(true)
    expect(passes({ origin: 'https://evil.test', 'sec-fetch-site': 'same-origin' })).toBe(false)
  })

  it('judges "Origin: null" by Sec-Fetch-Site', () => {
    expect(passes({ origin: 'null', 'sec-fetch-site': 'same-origin' })).toBe(true)
    expect(passes({ origin: 'null', 'sec-fetch-site': 'cross-site' })).toBe(false)
    expect(passes({ origin: 'null' })).toBe(false)
  })

  it('accepts a request without both headers, which does not come from a browser page', () => {
    expect(passes({})).toBe(true)
    expect(passes({ 'sec-fetch-site': 'cross-site' })).toBe(false)
  })
})
