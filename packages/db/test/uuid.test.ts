import { describe, expect, it } from 'vitest'
import { uuidFromString, uuidToString, uuidv7 } from '../src/index.ts'

describe('uuidv7', () => {
  it('has version 7 and the RFC 9562 variant', () => {
    const text = uuidToString(uuidv7())
    expect(text).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })

  it('starts with the time in milliseconds, so it grows with time', () => {
    const a = uuidv7(1_700_000_000_000)
    const b = uuidv7(1_700_000_000_001)
    expect(a.readUIntBE(0, 6)).toBe(1_700_000_000_000)
    expect(Buffer.compare(a, b)).toBe(-1)
  })

  it('converts to text and back', () => {
    const bytes = uuidv7()
    expect(uuidFromString(uuidToString(bytes)).equals(bytes)).toBe(true)
  })

  it('rejects text that is not a canonical UUID', () => {
    for (const bad of ['', 'abc', '0192F3A0-0000-7000-8000-000000000000', '0192f3a000007000800000000000000 ', '../../etc']) {
      expect(() => uuidFromString(bad)).toThrow('Invalid UUID')
    }
  })
})
