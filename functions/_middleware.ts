/**
 * Cloudflare Pages middleware — the production equivalent of the Vite
 * dev-server plugin in server/dataverseProxy.ts. It runs for every request:
 * the auth/proxy endpoints are handled here and everything else falls through
 * to the static SPA via `next()`.
 *
 * Unlike the dev server, Pages Functions are stateless between requests, so the
 * connection (incl. the client secret) is stored in an AES-GCM encrypted,
 * HttpOnly, Secure cookie instead of a module-global. The secret therefore
 * never reaches the browser in readable form, and the access token is acquired
 * server-side and cached per warm isolate.
 *
 * Required environment variable (Pages → Settings → Variables and Secrets):
 *   SESSION_SECRET — a long random string used to encrypt the session cookie.
 *
 * Endpoints (same contract as the dev proxy):
 *   POST /connect      { dataverseUrl, clientId, clientSecret, tenantId? }
 *   POST /disconnect
 *   POST /impersonate  { userId, userName } | {}
 *   GET  /connection   -> { connected, dataverseUrl, tenantId, impersonation }
 *   *    /dataverse/*   -> proxied with Authorization (+ MSCRMCallerID)
 */

interface Env {
  SESSION_SECRET?: string
}

interface Ctx {
  request: Request
  env: Env
  next: () => Promise<Response>
}

interface ActingUser {
  userId: string
  userName: string
}

interface Session {
  dataverseUrl: string
  tenantId: string
  clientId: string
  clientSecret: string
  impersonation: ActingUser | null
}

const COOKIE = 'dv_session'
const COOKIE_MAX_AGE = 60 * 60 * 8 // 8 hours

// Access tokens are cached per warm isolate so we don't re-mint one on every
// proxied call. Keyed by clientId so a re-connect with new creds is isolated.
const tokenCache = new Map<string, { token: string; expiresAt: number }>()

// --- crypto helpers (Web Crypto, available in the Workers runtime) ----------

function toB64Url(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64Url(str: string): Uint8Array {
  const s = str.replace(/-/g, '+').replace(/_/g, '/')
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(secret),
  )
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ])
}

async function seal(session: Session, secret: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await aesKey(secret)
  const data = new TextEncoder().encode(JSON.stringify(session))
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data),
  )
  const combined = new Uint8Array(iv.length + ct.length)
  combined.set(iv)
  combined.set(ct, iv.length)
  return toB64Url(combined)
}

async function unseal(value: string, secret: string): Promise<Session | null> {
  try {
    const combined = fromB64Url(value)
    const iv = combined.slice(0, 12)
    const ct = combined.slice(12)
    const key = await aesKey(secret)
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct)
    return JSON.parse(new TextDecoder().decode(data)) as Session
  } catch {
    return null // tampered, wrong key, or stale format
  }
}

// --- http helpers -----------------------------------------------------------

function json(status: number, body: unknown, setCookie?: string): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  }
  if (setCookie) headers['Set-Cookie'] = setCookie
  return new Response(JSON.stringify(body), { status, headers })
}

function sessionCookie(value: string): string {
  return `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${COOKIE_MAX_AGE}`
}

const CLEAR_COOKIE = `${COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('Cookie') ?? ''
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === name) return rest.join('=')
  }
  return null
}

async function getSession(
  request: Request,
  secret: string,
): Promise<Session | null> {
  const raw = readCookie(request, COOKIE)
  return raw ? unseal(raw, secret) : null
}

// --- Dataverse auth ---------------------------------------------------------

/** Discover the tenant GUID from the Dataverse 401 challenge. */
async function discoverTenant(dataverseUrl: string): Promise<string> {
  const res = await fetch(`${dataverseUrl}/api/data/v9.2/WhoAmI`, {
    headers: { Accept: 'application/json' },
  })
  const header = res.headers.get('www-authenticate') ?? ''
  const match = header.match(/login\.microsoftonline\.com\/([0-9a-fA-F-]{36})/)
  if (!match) {
    throw new Error(
      'Could not auto-detect the tenant from the environment URL. Enter the Tenant ID manually.',
    )
  }
  return match[1]
}

async function acquireToken(
  session: Session,
): Promise<{ token: string; expiresAt: number }> {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: session.clientId,
    client_secret: session.clientSecret,
    scope: `${session.dataverseUrl}/.default`,
  })
  const res = await fetch(
    `https://login.microsoftonline.com/${session.tenantId}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    },
  )
  const data = (await res.json()) as Record<string, any>
  if (!res.ok) {
    throw new Error(
      data.error_description ||
        data.error ||
        `Token request failed (${res.status})`,
    )
  }
  return {
    token: data.access_token as string,
    expiresAt: Date.now() + (Number(data.expires_in) - 60) * 1000,
  }
}

async function ensureToken(session: Session): Promise<string> {
  const cached = tokenCache.get(session.clientId)
  if (cached && Date.now() < cached.expiresAt) return cached.token
  const fresh = await acquireToken(session)
  tokenCache.set(session.clientId, fresh)
  return fresh.token
}

// --- proxy ------------------------------------------------------------------

const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'content-length',
  'authorization',
  'accept-encoding',
  'cookie',
])

async function handleProxy(
  request: Request,
  session: Session,
  url: URL,
): Promise<Response> {
  let token: string
  try {
    token = await ensureToken(session)
  } catch (e) {
    return json(401, { error: (e as Error).message })
  }

  const targetPath = url.pathname.replace(/^\/dataverse/, '')
  const targetUrl = `${session.dataverseUrl}${targetPath}${url.search}`

  const headers = new Headers()
  request.headers.forEach((v, k) => {
    if (!HOP_BY_HOP.has(k.toLowerCase())) headers.set(k, v)
  })
  headers.set('Authorization', `Bearer ${token}`)
  if (session.impersonation?.userId) {
    headers.set('MSCRMCallerID', session.impersonation.userId)
  }

  const method = request.method
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const body = hasBody ? await request.arrayBuffer() : undefined

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body: body && body.byteLength ? body : undefined,
    })
    const out = new Headers()
    const ct = upstream.headers.get('content-type')
    if (ct) out.set('Content-Type', ct)
    return new Response(await upstream.arrayBuffer(), {
      status: upstream.status,
      headers: out,
    })
  } catch (e) {
    return json(502, { error: `Upstream request failed: ${(e as Error).message}` })
  }
}

// --- router -----------------------------------------------------------------

export const onRequest = async (ctx: Ctx): Promise<Response> => {
  const { request, env, next } = ctx
  const url = new URL(request.url)
  const { pathname } = url
  const method = request.method

  const isApi =
    pathname === '/connect' ||
    pathname === '/disconnect' ||
    pathname === '/impersonate' ||
    pathname === '/connection' ||
    pathname.startsWith('/dataverse')

  if (!isApi) return next() // serve the static SPA

  const secret = env.SESSION_SECRET
  if (!secret) {
    return json(500, {
      error:
        'Server is missing the SESSION_SECRET environment variable. Set it in the Pages project settings.',
    })
  }

  if (pathname === '/connect' && method === 'POST') {
    try {
      const input = (await request.json().catch(() => ({}))) as Record<string, any>
      const dataverseUrl = String(input.dataverseUrl || '').replace(/\/+$/, '')
      const clientId = String(input.clientId || '')
      const clientSecret = String(input.clientSecret || '')
      if (!dataverseUrl || !clientId || !clientSecret) {
        return json(400, {
          error: 'dataverseUrl, clientId and clientSecret are required.',
        })
      }
      const tenantId =
        String(input.tenantId || '').trim() || (await discoverTenant(dataverseUrl))
      const session: Session = {
        dataverseUrl,
        tenantId,
        clientId,
        clientSecret,
        impersonation: null,
      }
      // Validate the credentials by minting a token before we set the cookie.
      tokenCache.set(clientId, await acquireToken(session))
      const cookie = sessionCookie(await seal(session, secret))
      return json(200, { connected: true, dataverseUrl, tenantId }, cookie)
    } catch (e) {
      return json(400, { error: (e as Error).message }, CLEAR_COOKIE)
    }
  }

  if (pathname === '/disconnect' && method === 'POST') {
    return json(200, { connected: false }, CLEAR_COOKIE)
  }

  if (pathname === '/impersonate' && method === 'POST') {
    const session = await getSession(request, secret)
    if (!session) return json(401, { error: 'Not connected.' })
    try {
      const input = (await request.json().catch(() => ({}))) as Record<string, any>
      const userId = String(input.userId || '').trim()
      session.impersonation = userId
        ? { userId, userName: String(input.userName || userId) }
        : null
      const cookie = sessionCookie(await seal(session, secret))
      return json(200, { impersonation: session.impersonation }, cookie)
    } catch (e) {
      return json(400, { error: (e as Error).message })
    }
  }

  if (pathname === '/connection' && method === 'GET') {
    const session = await getSession(request, secret)
    return json(200, {
      connected: !!session,
      dataverseUrl: session?.dataverseUrl,
      tenantId: session?.tenantId,
      impersonation: session?.impersonation ?? null,
    })
  }

  if (pathname.startsWith('/dataverse')) {
    const session = await getSession(request, secret)
    if (!session) {
      return json(401, { error: 'Not connected. Submit connection details first.' })
    }
    return handleProxy(request, session, url)
  }

  return next()
}
