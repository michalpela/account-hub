import * as client from 'openid-client'

export type GoogleProfile = {
  sub: string
  email: string
  emailVerified: boolean
  name: string | undefined
  givenName: string | undefined
  picture: string | undefined
  locale: string | undefined
}

export type GoogleChecks = { codeVerifier: string; state: string; nonce: string }

/** The two halves of a Google login: the redirect to Google and the code exchange when the user comes back. */
export interface GoogleLogin {
  authorizationUrl(params: { redirectUri: string; state: string; nonce: string; codeChallenge: string }): Promise<URL>
  /** Checks the ID token (signature, iss, aud, exp, nonce) and returns the profile. */
  finish(callbackUrl: URL, checks: GoogleChecks): Promise<GoogleProfile>
}

export type GoogleOptions = {
  clientId: string
  clientSecret: string
  /** Only tests change these. */
  issuer?: string
  fetch?: typeof fetch
}

const text = (value: unknown, max: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined

export function createGoogleLogin(options: GoogleOptions): GoogleLogin {
  const issuer = options.issuer ?? 'https://accounts.google.com'
  let configPromise: Promise<client.Configuration> | undefined

  // discovery on first use and kept; a failed attempt is retried on the next login
  const config = () => (configPromise ??= client.discovery(
    new URL(issuer), options.clientId, {}, client.ClientSecretPost(options.clientSecret),
    options.fetch ? { [client.customFetch]: options.fetch } : undefined,
  ).then((c) => {
    if (options.fetch) c[client.customFetch] = options.fetch
    return c
  }).catch((error: unknown) => {
    configPromise = undefined
    throw error
  }))

  return {
    async authorizationUrl({ redirectUri, state, nonce, codeChallenge }) {
      return client.buildAuthorizationUrl(await config(), {
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: 'openid email profile',
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
        prompt: 'select_account',
      })
    },

    async finish(callbackUrl, { codeVerifier, state, nonce }) {
      const tokens = await client.authorizationCodeGrant(await config(), callbackUrl, {
        pkceCodeVerifier: codeVerifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true,
      })
      const claims = tokens.claims()
      if (!claims || typeof claims.sub !== 'string' || !claims.sub) throw new Error('Google ID token has no sub')
      const email = text(claims['email'], 254)
      if (!email) throw new Error('Google ID token has no email')
      return {
        sub: claims.sub,
        email: email.toLowerCase(),
        emailVerified: claims['email_verified'] === true,
        name: text(claims['name'], 100),
        givenName: text(claims['given_name'], 100),
        picture: text(claims['picture'], 1000),
        locale: text(claims['locale'], 35),
      }
    },
  }
}
