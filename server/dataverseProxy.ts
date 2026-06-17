import type { Plugin, Connect } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'

/**
 * Dev-server middleware that performs Dataverse Server-to-Server (S2S)
 * authentication with the OAuth client-credentials grant, then proxies
 * Dataverse Web API calls with the acquired bearer token.
 *
 * The client secret is sent once from the browser to this local server and held
 * ONLY in memory — never written to disk and never exposed back to the browser.
 * This keeps the secret out of the SPA bundle and works around the fact that
 * neither the AAD token endpoint nor the Dataverse Web API allow browser CORS.
 *
 * Endpoints:
 *   POST /connect      { dataverseUrl, clientId, clientSecret, tenantId? }
 *   POST /disconnect
 *   POST /impersonate  { userId, userName } | {}  (empty body clears it)
 *   GET  /connection   -> { connected, dataverseUrl, tenantId, impersonation }
 *   *    /dataverse/*   -> proxied to <dataverseUrl>/* with Authorization
 *                          (+ MSCRMCallerID when impersonating a user)
 */

interface ActingUser {
  userId: string
  userName: string
}

interface Connection {
  dataverseUrl: string
  tenantId: string
  clientId: string
  clientSecret: string
  token?: string
  expiresAt?: number
  /** User to impersonate via MSCRMCallerID; null = act as the app user. */
  impersonation?: ActingUser | null
}

let connection: Connection | null = null

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(payload)
}

function readText(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

function readBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c as Buffer))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/** Discover the tenant GUID from the Dataverse 401 challenge. */
async function discoverTenant(dataverseUrl: string): Promise<string> {
  const res = await fetch(`${dataverseUrl}/api/data/v9.2/WhoAmI`, {
    headers: { Accept: 'application/json' },
  })
  const header = res.headers.get('www-authenticate') ?? ''
  const match = header.match(
    /login\.microsoftonline\.com\/([0-9a-fA-F-]{36})/,
  )
  if (!match) {
    throw new Error(
      'Could not auto-detect the tenant from the environment URL. Enter the Tenant ID manually.',
    )
  }
  return match[1]
}

async function acquireToken(conn: Connection): Promise<void> {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: conn.clientId,
    client_secret: conn.clientSecret,
    scope: `${conn.dataverseUrl}/.default`,
  })
  const res = await fetch(
    `https://login.microsoftonline.com/${conn.tenantId}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    },
  )
  const data = (await res.json()) as Record<string, any>
  if (!res.ok) {
    throw new Error(
      data.error_description || data.error || `Token request failed (${res.status})`,
    )
  }
  conn.token = data.access_token
  conn.expiresAt = Date.now() + (Number(data.expires_in) - 60) * 1000
}

async function ensureToken(conn: Connection): Promise<void> {
  if (!conn.token || !conn.expiresAt || Date.now() >= conn.expiresAt) {
    await acquireToken(conn)
  }
}

const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'content-length',
  'authorization',
  'accept-encoding',
])

async function handleProxy(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  search: string,
) {
  if (!connection) {
    return sendJson(res, 401, { error: 'Not connected. Submit connection details first.' })
  }
  try {
    await ensureToken(connection)
  } catch (e) {
    return sendJson(res, 401, { error: (e as Error).message })
  }

  const targetPath = pathname.replace(/^\/dataverse/, '')
  const targetUrl = `${connection.dataverseUrl}${targetPath}${search}`

  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string' && !HOP_BY_HOP.has(k.toLowerCase())) headers[k] = v
  }
  headers['Authorization'] = `Bearer ${connection.token}`
  if (connection.impersonation?.userId) {
    headers['MSCRMCallerID'] = connection.impersonation.userId
  }

  const method = req.method ?? 'GET'
  const hasBody = method !== 'GET' && method !== 'HEAD'
  const body = hasBody ? await readBuffer(req) : undefined

  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body: body && body.length ? new Uint8Array(body) : undefined,
    })
    res.statusCode = upstream.status
    const ct = upstream.headers.get('content-type')
    if (ct) res.setHeader('Content-Type', ct)
    const buf = Buffer.from(await upstream.arrayBuffer())
    res.end(buf)
  } catch (e) {
    sendJson(res, 502, { error: `Upstream request failed: ${(e as Error).message}` })
  }
}

export function dataverseProxy(): Plugin {
  return {
    name: 'dataverse-s2s-proxy',
    configureServer(server) {
      const handler: Connect.NextHandleFunction = (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const { pathname, search } = url

        if (pathname === '/connect' && req.method === 'POST') {
          void (async () => {
            try {
              const input = JSON.parse((await readText(req)) || '{}')
              const dataverseUrl = String(input.dataverseUrl || '').replace(/\/+$/, '')
              const clientId = String(input.clientId || '')
              const clientSecret = String(input.clientSecret || '')
              if (!dataverseUrl || !clientId || !clientSecret) {
                return sendJson(res, 400, {
                  error: 'dataverseUrl, clientId and clientSecret are required.',
                })
              }
              const tenantId =
                String(input.tenantId || '').trim() ||
                (await discoverTenant(dataverseUrl))
              const conn: Connection = {
                dataverseUrl,
                tenantId,
                clientId,
                clientSecret,
                impersonation: null,
              }
              await acquireToken(conn)
              connection = conn
              sendJson(res, 200, { connected: true, dataverseUrl, tenantId })
            } catch (e) {
              connection = null
              sendJson(res, 400, { error: (e as Error).message })
            }
          })()
          return
        }

        if (pathname === '/disconnect' && req.method === 'POST') {
          connection = null
          return sendJson(res, 200, { connected: false })
        }

        if (pathname === '/impersonate' && req.method === 'POST') {
          void (async () => {
            if (!connection) {
              return sendJson(res, 401, { error: 'Not connected.' })
            }
            try {
              const input = JSON.parse((await readText(req)) || '{}')
              const userId = String(input.userId || '').trim()
              connection.impersonation = userId
                ? { userId, userName: String(input.userName || userId) }
                : null
              sendJson(res, 200, { impersonation: connection.impersonation })
            } catch (e) {
              sendJson(res, 400, { error: (e as Error).message })
            }
          })()
          return
        }

        if (pathname === '/connection' && req.method === 'GET') {
          return sendJson(res, 200, {
            connected: !!connection,
            dataverseUrl: connection?.dataverseUrl,
            tenantId: connection?.tenantId,
            impersonation: connection?.impersonation ?? null,
          })
        }

        if (pathname.startsWith('/dataverse')) {
          void handleProxy(req, res, pathname, search)
          return
        }

        next()
      }
      server.middlewares.use(handler)
    },
  }
}
