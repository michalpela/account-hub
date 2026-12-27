import type { DemoConfig } from './app.ts'

const isLocal = (text: string) => ['localhost', '127.0.0.1'].includes(new URL(text).hostname)

/** Settings of the test page from the shared local .env. It works only on this computer. */
export function demoConfigFromEnv(env: Record<string, string | undefined> = process.env): DemoConfig & { port: number } {
  const get = (name: string, fallback?: string) => {
    const value = env[name] ?? fallback
    if (!value) throw new Error(`Missing setting ${name}; run npm run demo:setup first`)
    return value
  }
  const config = {
    issuer: get('ISSUER'), baseUrl: get('DEMO_URL', 'http://localhost:3002'), clientId: 'demo',
    clientKey: get('DEMO_CLIENT_KEY'), cookieSecret: get('DEMO_COOKIE_SECRET'),
  }
  if (!isLocal(config.issuer) || !isLocal(config.baseUrl)) throw new Error('The test page works only with a local hub')
  return { ...config, port: Number(new URL(config.baseUrl).port || 80) }
}
