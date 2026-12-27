import { createHash } from 'node:crypto'
import type { App, Db } from '@account-hub/db'
import type { Adapter, AdapterPayload } from 'oidc-provider'
import { z } from 'zod'

const sha256 = (text: string): Buffer => createHash('sha256').update(text).digest()

// Set in the stored payload when `jti` was removed because it equals the id (a bearer secret).
const JTI_REMOVED = '__jtiRemoved' as const

const StringArray = z.array(z.string())

/** Turns a row of `apps` into oidc-provider client metadata. Every client uses the same strict settings. */
export function clientMetadata(app: App): AdapterPayload {
  return {
    client_id: app.id,
    client_name: app.name,
    client_uri: app.url,
    redirect_uris: StringArray.parse(JSON.parse(app.redirect_uris)),
    post_logout_redirect_uris: StringArray.parse(JSON.parse(app.post_logout_redirect_uris)),
    jwks: JSON.parse(app.jwks) as AdapterPayload['jwks'],
    scope: app.scopes,
    response_types: ['code'],
    grant_types: ['authorization_code'],
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_signing_alg: 'ES256',
    id_token_signed_response_alg: 'ES256',
    // projects can then ask for a fresh login before dangerous actions
    require_auth_time: true,
  }
}

class ClientAdapter implements Adapter {
  private readonly db: Db

  constructor(db: Db) {
    this.db = db
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    const app = await this.db.selectFrom('apps').selectAll()
      .where('id', '=', id).where('login', '=', 1).where('disabled_at', 'is', null).executeTakeFirst()
    return app ? clientMetadata(app) : undefined
  }

  // Clients are managed with the CLI, never by the provider.
  upsert(): Promise<void> { return Promise.reject(new Error('Clients are read-only')) }
  destroy(): Promise<void> { return Promise.reject(new Error('Clients are read-only')) }
  consume(): Promise<void> { return Promise.reject(new Error('Clients are read-only')) }
  revokeByGrantId(): Promise<void> { return Promise.reject(new Error('Clients are read-only')) }
  findByUid(): Promise<undefined> { return Promise.resolve(undefined) }
  findByUserCode(): Promise<undefined> { return Promise.resolve(undefined) }
}

/**
 * Stores sessions, codes, interactions and grants in `oidc_store`. The id of each row (for example
 * an authorization code or the session cookie value) is kept only as a SHA-256 hash, so a copy of
 * the database cannot be used to log in.
 */
class StoreAdapter implements Adapter {
  private readonly db: Db
  private readonly model: string

  constructor(db: Db, model: string) {
    this.db = db
    this.model = model
  }

  async upsert(id: string, payload: AdapterPayload, expiresIn?: number): Promise<void> {
    const { jti, ...rest } = payload
    const stored = jti === id ? { ...rest, [JTI_REMOVED]: true } : payload
    const row = {
      payload: JSON.stringify(stored),
      grant_id_hash: payload.grantId ? sha256(payload.grantId) : null,
      uid_hash: payload.uid ? sha256(payload.uid) : null,
      expires_at: expiresIn ? new Date(Date.now() + expiresIn * 1000) : null,
    }
    await this.db.insertInto('oidc_store')
      .values({ model: this.model, id_hash: sha256(id), consumed_at: null, ...row })
      .onDuplicateKeyUpdate(row)
      .execute()
  }

  async find(id: string): Promise<AdapterPayload | undefined> {
    return this.findWhere('id_hash', sha256(id), id)
  }

  async findByUid(uid: string): Promise<AdapterPayload | undefined> {
    return this.findWhere('uid_hash', sha256(uid))
  }

  findByUserCode(): Promise<undefined> {
    return Promise.resolve(undefined) // device flow is disabled
  }

  async consume(id: string): Promise<void> {
    await this.db.updateTable('oidc_store').set({ consumed_at: new Date() })
      .where('model', '=', this.model).where('id_hash', '=', sha256(id)).execute()
  }

  async destroy(id: string): Promise<void> {
    await this.db.deleteFrom('oidc_store')
      .where('model', '=', this.model).where('id_hash', '=', sha256(id)).execute()
  }

  async revokeByGrantId(grantId: string): Promise<void> {
    await this.db.deleteFrom('oidc_store').where('grant_id_hash', '=', sha256(grantId)).execute()
  }

  private async findWhere(column: 'id_hash' | 'uid_hash', value: Buffer, id?: string): Promise<AdapterPayload | undefined> {
    const row = await this.db.selectFrom('oidc_store').select(['payload', 'consumed_at'])
      .where('model', '=', this.model).where(column, '=', value)
      .where((eb) => eb.or([eb('expires_at', 'is', null), eb('expires_at', '>', new Date())]))
      .executeTakeFirst()
    if (!row) return undefined
    const { [JTI_REMOVED]: removed, ...payload } = JSON.parse(row.payload) as AdapterPayload & { [JTI_REMOVED]?: true }
    // findByUid does not know the id; those callers only read the session and never save it again
    if (removed === true && id !== undefined) payload.jti = id
    if (row.consumed_at) payload.consumed = Math.floor(row.consumed_at.getTime() / 1000)
    return payload
  }
}

/** Ends one hub login. The provider cannot do it by uid, because the id of the row is only a hash. */
export async function deleteSessionByUid(db: Db, uid: string): Promise<void> {
  await db.deleteFrom('oidc_store').where('model', '=', 'Session').where('uid_hash', '=', sha256(uid)).execute()
}

export function createAdapterFactory(db: Db): (model: string) => Adapter {
  return (model) => (model === 'Client' ? new ClientAdapter(db) : new StoreAdapter(db, model))
}
