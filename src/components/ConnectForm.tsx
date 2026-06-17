import { useState } from 'react'
import { connect, type ConnectionState } from '../api/connection'

interface Props {
  defaultUrl?: string
  onConnected: (state: ConnectionState) => void
}

/**
 * Connection screen for app-only (client-credentials / S2S) auth. The user
 * supplies the environment URL, application (client) ID and secret. These are
 * sent to the local server which performs the token exchange.
 */
export default function ConnectForm({ defaultUrl, onConnected }: Props) {
  const [dataverseUrl, setDataverseUrl] = useState(defaultUrl ?? '')
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [tenantId, setTenantId] = useState('')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const state = await connect({
        dataverseUrl: dataverseUrl.trim(),
        clientId: clientId.trim(),
        clientSecret,
        tenantId: tenantId.trim() || undefined,
      })
      onConnected(state)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="center-screen">
      <form className="login-card" onSubmit={submit}>
        <h1>Connect to Dataverse</h1>
        <p className="muted" style={{ marginTop: 0 }}>
          Sign in with an application (client) ID &amp; secret. The app
          registration must have an <strong>application user</strong> with a
          security role in the target environment.
        </p>

        <div className="field" style={{ marginBottom: 12 }}>
          <label>Environment URL</label>
          <input
            type="text"
            placeholder="https://yourorg.crm6.dynamics.com"
            value={dataverseUrl}
            onChange={(e) => setDataverseUrl(e.target.value)}
            required
          />
        </div>

        <div className="field" style={{ marginBottom: 12 }}>
          <label>Application (client) ID</label>
          <input
            type="text"
            placeholder="00000000-0000-0000-0000-000000000000"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            required
          />
        </div>

        <div className="field" style={{ marginBottom: 12 }}>
          <label>Client secret</label>
          <input
            type="password"
            placeholder="Client secret value"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            autoComplete="off"
            required
          />
        </div>

        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          style={{ border: 'none', background: 'none', color: 'var(--accent)', padding: 0, marginBottom: 8 }}
        >
          {showAdvanced ? '− Hide advanced' : '+ Advanced (Tenant ID)'}
        </button>

        {showAdvanced && (
          <div className="field" style={{ marginBottom: 12 }}>
            <label>Tenant ID (optional — auto-detected if blank)</label>
            <input
              type="text"
              placeholder="auto-detect from environment URL"
              value={tenantId}
              onChange={(e) => setTenantId(e.target.value)}
            />
          </div>
        )}

        {error && (
          <div className="banner error-banner" style={{ margin: '8px 0' }}>
            {error}
          </div>
        )}

        <button className="primary" type="submit" disabled={busy} style={{ width: '100%' }}>
          {busy ? 'Connecting…' : 'Connect'}
        </button>

        <p className="muted" style={{ fontSize: 12, marginTop: 16 }}>
          The secret is sent to the local dev server for the token exchange and
          kept in memory only — it is never stored in the browser or on disk.
        </p>
      </form>
    </div>
  )
}
