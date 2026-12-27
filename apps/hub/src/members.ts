import { createHash } from 'node:crypto'
import { canUseApp, uuidFromString, type Db } from '@account-hub/db'
import express, { type Request, type Response, type Router } from 'express'
import { createLocalJWKSet, decodeJwt, jwtVerify, type JSONWebKeySet } from 'jose'
import { sql } from 'kysely'
import type { Audit } from './audit.ts'
import { hit, type Limit } from './rate-limit.ts'

const MAX_TOKEN_SECONDS = 60
const CLOCK_TOLERANCE = 30
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

type Deps = { db: Db; issuer: string; audit: Audit; limit: Limit; accessLimit: Limit }

class ApiError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string) {
    super(code)
    this.status = status
    this.code = code
  }
}

/**
 * Checks the Bearer token of a project: ES256, signed with a key of that project, iss = sub = the project,
 * aud = <issuer>/api, short life, jti used only once. Returns the project id.
 */
async function authenticate(db: Db, issuer: string, req: Request, appId: string): Promise<string> {
  const header = req.get('authorization') ?? ''
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(header)?.[1]
  if (!token) throw new ApiError(401, 'invalid_token')
  let claimed: string | undefined
  try {
    claimed = decodeJwt(token).iss
  } catch {
    throw new ApiError(401, 'invalid_token')
  }
  if (claimed !== appId) throw new ApiError(403, 'wrong_app')

  const app = await db.selectFrom('apps').select(['jwks', 'disabled_at'])
    .where('id', '=', appId).where('login', '=', 1).executeTakeFirst()
  if (!app || app.disabled_at) throw new ApiError(401, 'invalid_token')
  let payload
  try {
    ({ payload } = await jwtVerify(token, createLocalJWKSet(JSON.parse(app.jwks) as JSONWebKeySet), {
      algorithms: ['ES256'], issuer: appId, subject: appId, audience: `${issuer}/api`,
      requiredClaims: ['jti', 'exp', 'iat'], maxTokenAge: MAX_TOKEN_SECONDS + CLOCK_TOLERANCE, clockTolerance: CLOCK_TOLERANCE,
      typ: 'JWT',
    }))
  } catch {
    throw new ApiError(401, 'invalid_token')
  }
  const exp = Number(payload.exp)
  // a token must not live longer than a minute, whatever iat says
  if (exp - Date.now() / 1000 > MAX_TOKEN_SECONDS + CLOCK_TOLERANCE || typeof payload.jti !== 'string' || payload.jti.length > 200) {
    throw new ApiError(401, 'invalid_token')
  }
  const jtiHash = createHash('sha256').update(`${appId}:${payload.jti}`).digest()
  await db.deleteFrom('api_replay').where('expires_at', '<=', new Date()).execute()
  try {
    await db.insertInto('api_replay').values({ jti_hash: jtiHash, expires_at: new Date((exp + CLOCK_TOLERANCE) * 1000) }).execute()
  } catch (error) {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') throw new ApiError(401, 'token_reused')
    throw error
  }
  return appId
}

/**
 * PUT / DELETE /api/apps/:app/members/:user – a project says that a user has or no longer has an account there.
 * GET /api/apps/:app/members/:user/access – a project asks if a user may still use it: {"access": true} or false.
 */
export function membersApi({ db, issuer, audit, limit, accessLimit }: Deps): Router {
  const r = express.Router()

  const handle = (method: 'PUT' | 'DELETE' | 'GET') => async (req: Request, res: Response) => {
    const appId = String(req.params['app'])
    const userParam = String(req.params['user'])
    try {
      if (!/^[a-z][a-z0-9-]{1,39}$/.test(appId)) throw new ApiError(404, 'not_found')
      const [bucket, most] = method === 'GET' ? ['access', accessLimit] : ['api', limit]
      const { hits } = await hit(db, `${bucket}:${appId}`, most)
      if (hits > most.limit) throw new ApiError(429, 'too_many_requests')
      await authenticate(db, issuer, req, appId)
      if (!UUID.test(userParam)) throw new ApiError(404, 'unknown_user')
      const userId = uuidFromString(userParam)
      if (method === 'GET') {
        res.json({ access: await canUseApp(db, userId, appId) })
        return
      }
      const user = await db.selectFrom('users').select('disabled_at').where('id', '=', userId).executeTakeFirst()

      if (method === 'DELETE') {
        const result = await db.deleteFrom('user_apps').where('user_id', '=', userId).where('app_id', '=', appId).executeTakeFirst()
        if (result.numDeletedRows > 0n) void audit({ event: 'member.removed', userId: userParam, appId, ip: req.ip })
        res.status(204).end()
        return
      }
      if (!user || user.disabled_at) throw new ApiError(404, 'unknown_user')
      // a project knows a hub user id only after that user logged in to it, and may add only such users
      const login = await db.selectFrom('app_logins').select('user_id').where('user_id', '=', userId).where('app_id', '=', appId).executeTakeFirst()
      if (!login) throw new ApiError(403, 'user_not_logged_in')
      const result = await sql`INSERT IGNORE INTO user_apps (user_id, app_id) VALUES (${userId}, ${appId})`.execute(db)
      if ((result.numAffectedRows ?? 0n) > 0n) void audit({ event: 'member.added', userId: userParam, appId, ip: req.ip })
      res.status(204).end()
    } catch (error) {
      if (!(error instanceof ApiError)) throw error
      if (error.status === 401) res.setHeader('www-authenticate', `Bearer error="${error.code === 'token_reused' ? 'invalid_token' : error.code}"`)
      if (error.status === 401 || error.status === 403) void audit({ event: 'api.refused', appId, ip: req.ip, details: { error: error.code } })
      res.status(error.status).json({ error: error.code })
    }
  }

  r.put('/api/apps/:app/members/:user', handle('PUT'))
  r.delete('/api/apps/:app/members/:user', handle('DELETE'))
  r.get('/api/apps/:app/members/:user/access', handle('GET'))
  r.use('/api', (_req, res) => { res.status(404).json({ error: 'not_found' }) })
  return r
}
