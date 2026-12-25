import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { floodLimit } from '../src/flood.ts'

let server: Server
let base: string

beforeAll(async () => {
  const app = express()
  app.set('trust proxy', 1)
  app.use(floodLimit((_req, res) => { res.send('slow down') }, 3))
  app.get('/', (_req, res) => { res.send('ok') })
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => { resolve(s) })
  })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(async () => {
  await new Promise((resolve) => { server.close(resolve) })
})

const get = (ip: string) => fetch(`${base}/`, { headers: { 'x-forwarded-for': ip } })

describe('flood limit', () => {
  it('answers 429 after too many requests from one address', async () => {
    const statuses = []
    for (let i = 0; i < 4; i++) statuses.push((await get('203.0.113.1')).status)
    expect(statuses).toEqual([200, 200, 200, 429])
    const blocked = await get('203.0.113.1')
    expect(await blocked.text()).toBe('slow down')
    expect(blocked.headers.get('ratelimit-policy')).toContain('q=3')
  })

  it('counts each address on its own', async () => {
    for (let i = 0; i < 3; i++) await get('203.0.113.2')
    expect((await get('203.0.113.3')).status).toBe(200)
  })
})
