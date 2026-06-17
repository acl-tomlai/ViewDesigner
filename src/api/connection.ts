/** The user the app-only connection is currently impersonating, if any. */
export interface ActingUser {
  userId: string
  userName: string
}

export interface ConnectionState {
  connected: boolean
  dataverseUrl?: string
  tenantId?: string
  /** null / undefined means calls run as the application user itself. */
  impersonation?: ActingUser | null
}

export interface ConnectInput {
  dataverseUrl: string
  clientId: string
  clientSecret: string
  /** Optional — auto-detected from the environment URL when omitted. */
  tenantId?: string
}

/** Current server-side connection status (secret is never returned). */
export async function getConnection(): Promise<ConnectionState> {
  const res = await fetch('/connection')
  return res.json()
}

/** Send connection details to the local server, which performs the token exchange. */
export async function connect(input: ConnectInput): Promise<ConnectionState> {
  const res = await fetch('/connect', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Connection failed')
  return { connected: true, dataverseUrl: data.dataverseUrl, tenantId: data.tenantId }
}

/**
 * Set (or clear, with `null`) the user the connection impersonates. The proxy
 * then injects an `MSCRMCallerID` header so Dataverse runs every call as that
 * user — including resolving `/userqueries` to *their* personal views.
 */
export async function setImpersonation(
  user: ActingUser | null,
): Promise<ActingUser | null> {
  const res = await fetch('/impersonate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(user ?? {}),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Failed to set impersonation')
  return data.impersonation ?? null
}

export async function disconnect(): Promise<void> {
  await fetch('/disconnect', { method: 'POST' })
}
