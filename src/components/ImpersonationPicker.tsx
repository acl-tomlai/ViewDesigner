import { useState } from 'react'
import type { DataverseClient } from '../api/dataverse'
import type { ActingUser } from '../api/connection'
import type { SystemUser } from '../types'

interface Props {
  current: ActingUser | null
  client: DataverseClient
  disabled?: boolean
  onChange: (user: ActingUser | null) => void
}

/**
 * Dropdown to pick which Dataverse user the app-only connection impersonates.
 * The user list is loaded lazily on first focus to avoid an extra query for
 * sessions that never impersonate. "App user" clears impersonation.
 */
export default function ImpersonationPicker({
  current,
  client,
  disabled,
  onChange,
}: Props) {
  const [users, setUsers] = useState<SystemUser[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const ensureUsers = async () => {
    if (users || loading) return
    setLoading(true)
    setError('')
    try {
      setUsers(await client.getUsers())
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const select = (id: string) => {
    if (!id) return onChange(null)
    const u = users?.find((x) => x.id === id)
    onChange(u ? { userId: u.id, userName: u.fullName } : null)
  }

  // Keep the current impersonation visible even before the list has loaded.
  const showCurrentFallback =
    current && !users?.some((u) => u.id === current.userId)

  return (
    <select
      className="acting-as"
      value={current?.userId ?? ''}
      disabled={disabled}
      onFocus={ensureUsers}
      onChange={(e) => select(e.target.value)}
      title={
        error
          ? `Could not load users: ${error}`
          : 'Run Dataverse calls as this user (impersonation)'
      }
    >
      <option value="">App user (no impersonation)</option>
      {showCurrentFallback && (
        <option value={current!.userId}>{current!.userName}</option>
      )}
      {loading && <option disabled>Loading users…</option>}
      {error && !users && <option disabled>⚠ {error}</option>}
      {users?.map((u) => (
        <option key={u.id} value={u.id}>
          {u.fullName}
          {u.domainName ? ` (${u.domainName})` : ''}
        </option>
      ))}
    </select>
  )
}
