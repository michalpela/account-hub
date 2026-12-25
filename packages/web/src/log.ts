export type Fields = Record<string, unknown>

export interface Logger {
  info(message: string, fields?: Fields): void
  warn(message: string, fields?: Fields): void
  error(message: string, error?: unknown, fields?: Fields): void
}

// keys whose values never go to the logs
const SECRET_KEY = /token|secret|password|passwd|cookie|authorization|assertion|verifier|nonce|state|code|jwt|key|credential|session/i

/** Replaces the query string of a URL in one word of text (a run without spaces and quotes). */
function stripWordQuery(word: string): string {
  const start = word.search(/https?:\/\//)
  if (start < 0) return word
  const query = word.indexOf('?', start)
  if (query < 0) return word
  const hash = word.indexOf('#', start)
  if (hash >= 0 && hash < query) return word
  return `${word.slice(0, query)}?[redacted]${hash < 0 ? '' : word.slice(hash)}`
}

// one pass over separate words, so the time grows linearly with the text
const stripQuery = (text: string) => text.replace(/[^\s"']+/g, stripWordQuery)

/** Removes secrets: values of secret-looking keys, query strings of URLs, and anything too deep or too long. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[deep]'
  if (typeof value === 'string') return stripQuery(value).slice(0, 2000)
  if (typeof value !== 'object' || value === null) return value
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1))
  if (value instanceof Error) {
    return { name: value.name, message: redact(value.message, depth + 1), stack: redact(value.stack, depth + 1) }
  }
  const out: Record<string, unknown> = {}
  for (const [key, v] of Object.entries(value)) out[key] = SECRET_KEY.test(key) ? '[redacted]' : redact(v, depth + 1)
  return out
}

/** One JSON line per event, on stdout (info) or stderr (warn, error). */
export function createLogger(write: (line: string, level: 'info' | 'warn' | 'error') => void = defaultWrite): Logger {
  const emit = (level: 'info' | 'warn' | 'error', message: string, fields: Fields = {}) => {
    write(JSON.stringify({ time: new Date().toISOString(), level, message, ...(redact(fields) as Fields) }), level)
  }
  return {
    info: (message, fields) => { emit('info', message, fields) },
    warn: (message, fields) => { emit('warn', message, fields) },
    error: (message, error, fields) => { emit('error', message, { ...fields, ...(error === undefined ? {} : { error }) }) },
  }
}

function defaultWrite(line: string, level: 'info' | 'warn' | 'error') {
  if (level === 'info') process.stdout.write(line + '\n')
  else process.stderr.write(line + '\n')
}

export const silentLogger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined }
