import { useCallback, useEffect, useMemo, useState } from 'react'
import { DataverseClient } from './api/dataverse'
import {
  disconnect,
  getConnection,
  setImpersonation,
  type ActingUser,
  type ConnectionState,
} from './api/connection'
import type {
  AttributeInfo,
  SolutionInfo,
  TableInfo,
  ViewInfo,
  ViewKind,
} from './types'
import { formatXml, isValidXml } from './utils/viewXml'
import ConnectForm from './components/ConnectForm'
import XmlEditor from './components/XmlEditor'
import ColumnManager from './components/ColumnManager'
import ImpersonationPicker from './components/ImpersonationPicker'
import PersonalViewManager from './components/PersonalViewManager'

const defaultUrl = (import.meta.env.VITE_DATAVERSE_URL as string) || ''

type Tab = 'columns' | 'fetch' | 'layout'

function Designer({
  connection,
  onDisconnect,
}: {
  connection: ConnectionState
  onDisconnect: () => void
}) {
  const client = useMemo(() => new DataverseClient(), [])

  const [tables, setTables] = useState<TableInfo[]>([])
  const [tableName, setTableName] = useState('')
  const [views, setViews] = useState<ViewInfo[]>([])
  const [viewId, setViewId] = useState('')
  const [solutions, setSolutions] = useState<SolutionInfo[]>([])
  // Unique name of the solution to add system views to on save/copy ('' = none).
  const [solutionName, setSolutionName] = useState('')
  const [attributes, setAttributes] = useState<AttributeInfo[]>([])

  const [fetchXml, setFetchXml] = useState('')
  const [layoutXml, setLayoutXml] = useState('')
  const [original, setOriginal] = useState({ fetchXml: '', layoutXml: '' })

  const [acting, setActing] = useState<ActingUser | null>(
    connection.impersonation ?? null,
  )

  const [tab, setTab] = useState<Tab>('columns')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  // Bumped on reload so the ColumnManager remounts and re-reads the fresh XML.
  const [reloadKey, setReloadKey] = useState(0)
  const [showViewMgr, setShowViewMgr] = useState(false)

  const table = tables.find((t) => t.logicalName === tableName) ?? null
  const view = views.find((v) => v.id === viewId) ?? null
  const personalViews = views.filter((v) => v.kind === 'personal')
  const dirty =
    fetchXml !== original.fetchXml || layoutXml !== original.layoutXml

  const run = useCallback(async (fn: () => Promise<void>) => {
    setError('')
    setLoading(true)
    try {
      await fn()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    run(async () => {
      const [t, s] = await Promise.all([
        client.getTables(),
        client.getSolutions(),
      ])
      setTables(t)
      setSolutions(s)
    })
  }, [client, run])

  const onSelectTable = (logical: string) => {
    setTableName(logical)
    setViewId('')
    setViews([])
    setFetchXml('')
    setLayoutXml('')
    setStatus('')
    if (!logical) return
    run(async () => {
      const [v, a] = await Promise.all([
        client.getViews(logical),
        client.getAttributes(logical),
      ])
      setViews(v)
      setAttributes(a)
    })
  }

  const onSelectView = (id: string) => {
    setViewId(id)
    setStatus('')
    const v = views.find((x) => x.id === id)
    if (!v) return
    const f = formatXml(v.fetchXml)
    const l = formatXml(v.layoutXml)
    setFetchXml(f)
    setLayoutXml(l)
    setOriginal({ fetchXml: f, layoutXml: l })
  }

  // Switching the impersonated user changes which tables, views and personal
  // (userquery) views are visible, so reset the selection and reload tables
  // under the new identity.
  const onActAs = (user: ActingUser | null) =>
    run(async () => {
      const saved = await setImpersonation(user)
      setActing(saved)
      setTableName('')
      setViewId('')
      setViews([])
      setAttributes([])
      setFetchXml('')
      setLayoutXml('')
      setOriginal({ fetchXml: '', layoutXml: '' })
      setStatus(
        saved ? `Now acting as ${saved.userName}.` : 'Now acting as the app user.',
      )
      setTables(await client.getTables())
    })

  const reloadView = () =>
    run(async () => {
      if (!view) return
      if (
        dirty &&
        !window.confirm(
          'Reloading will discard your unsaved changes and fetch the latest version from Dataverse. Continue?',
        )
      ) {
        return
      }
      const fresh = await client.getView(view.id, view.kind)
      const f = formatXml(fresh.fetchXml)
      const l = formatXml(fresh.layoutXml)
      setFetchXml(f)
      setLayoutXml(l)
      setOriginal({ fetchXml: f, layoutXml: l })
      setViews((prev) => prev.map((x) => (x.id === fresh.id ? fresh : x)))
      setReloadKey((k) => k + 1)
      setStatus('Reloaded latest version from Dataverse.')
    })

  // Re-fetch the view list (and attributes) for the current table so views
  // created elsewhere in the system show up, and refresh the selected view's
  // content too when there are no unsaved changes to preserve.
  const refreshViews = () =>
    run(async () => {
      if (!tableName) return
      const [v, a] = await Promise.all([
        client.getViews(tableName),
        client.getAttributes(tableName),
      ])
      setViews(v)
      setAttributes(a)

      if (viewId) {
        const current = v.find((x) => x.id === viewId)
        if (!current) {
          // The previously selected view no longer exists in the system.
          setViewId('')
          setFetchXml('')
          setLayoutXml('')
          setOriginal({ fetchXml: '', layoutXml: '' })
          setStatus(
            `View list refreshed (${v.length}). The selected view no longer exists in Dataverse.`,
          )
          return
        }
        if (!dirty) {
          const f = formatXml(current.fetchXml)
          const l = formatXml(current.layoutXml)
          setFetchXml(f)
          setLayoutXml(l)
          setOriginal({ fetchXml: f, layoutXml: l })
          setReloadKey((k) => k + 1)
        }
      }

      setStatus(
        `View list refreshed — ${v.length} view${v.length === 1 ? '' : 's'}${
          viewId && dirty ? ' (kept your unsaved changes)' : ''
        }.`,
      )
    })

  // Bulk-delete personal views, then refresh the list. Partial failures are
  // reported rather than aborting the whole batch.
  const deletePersonalViews = (ids: string[]) =>
    run(async () => {
      if (!ids.length) return
      if (
        !window.confirm(
          `Delete ${ids.length} personal view${ids.length === 1 ? '' : 's'}? This cannot be undone.`,
        )
      ) {
        return
      }
      const results = await Promise.allSettled(
        ids.map((id) => client.deletePersonalView(id)),
      )
      const failed = results.filter((r) => r.status === 'rejected').length
      const deleted = ids.length - failed

      const v = await client.getViews(tableName)
      setViews(v)
      // Clear the open view if it was one of the deleted ones.
      if (viewId && !v.some((x) => x.id === viewId)) {
        setViewId('')
        setFetchXml('')
        setLayoutXml('')
        setOriginal({ fetchXml: '', layoutXml: '' })
      }
      setShowViewMgr(false)

      if (deleted === 0) {
        const first = results.find(
          (r): r is PromiseRejectedResult => r.status === 'rejected',
        )
        throw new Error(
          (first?.reason as Error)?.message ?? 'Failed to delete views.',
        )
      }
      setStatus(
        `Deleted ${deleted} personal view${deleted === 1 ? '' : 's'}` +
          (failed ? ` — ${failed} failed.` : '.'),
      )
    })

  const renameView = () =>
    run(async () => {
      if (!view || !table) return
      const input = window.prompt('New view name:', view.name)
      if (input == null) return
      const name = input.trim()
      if (!name || name === view.name) return

      await client.renameView(view, name)
      // System views need a publish for the new name to go live.
      if (view.kind === 'system') await client.publishEntity(table.logicalName)
      setViews((prev) =>
        prev.map((v) => (v.id === view.id ? { ...v, name } : v)),
      )
      setStatus(`Renamed view to "${name}".`)
    })

  // Add the currently selected system view to the chosen solution without
  // re-saving its XML.
  const addToSolution = () =>
    run(async () => {
      if (!view) return
      if (!solutionName) throw new Error('Pick a solution first.')
      if (view.kind !== 'system') {
        throw new Error("Personal views can't be added to a solution.")
      }
      await client.addViewToSolution(view.id, solutionName)
      const sol = solutions.find((s) => s.uniqueName === solutionName)
      setStatus(
        `Added "${view.name}" to solution "${sol?.friendlyName ?? solutionName}".`,
      )
    })

  const copyView = (asKind: ViewKind) =>
    run(async () => {
      if (!view || !table) return
      if (!isValidXml(fetchXml) || !isValidXml(layoutXml)) {
        throw new Error('Fix invalid XML before copying.')
      }
      const label = asKind === 'personal' ? 'personal view' : 'view'
      const name = window.prompt(
        `Name for the new ${label}:`,
        `Copy of ${view.name}`,
      )
      if (!name) return

      const newId = await client.createView({
        name,
        returnedTypeCode: view.returnedTypeCode,
        fetchXml,
        layoutXml,
        kind: asKind,
        // querytype only applies to system views; personal views ignore it.
        queryType: asKind === 'system' ? view.queryType : null,
      })

      // Add the new system view to the selected solution before publishing.
      let note = ''
      if (solutionName && asKind === 'system') {
        await client.addViewToSolution(newId, solutionName)
        const sol = solutions.find((s) => s.uniqueName === solutionName)
        note = ` Added to solution "${sol?.friendlyName ?? solutionName}".`
      }

      if (asKind === 'system') await client.publishEntity(table.logicalName)

      // Refresh the list so the new view shows, then select it.
      const refreshed = await client.getViews(table.logicalName)
      setViews(refreshed)
      const created = refreshed.find((v) => v.id === newId)
      if (created) {
        const f = formatXml(created.fetchXml)
        const l = formatXml(created.layoutXml)
        setViewId(newId)
        setFetchXml(f)
        setLayoutXml(l)
        setOriginal({ fetchXml: f, layoutXml: l })
        setReloadKey((k) => k + 1)
      }
      setStatus(`Created new ${asKind} view "${name}".${note}`)
    })

  const applyColumns = (f: string, l: string) => {
    setFetchXml(f)
    setLayoutXml(l)
    setStatus('Columns applied to XML — not yet published.')
  }

  const saveAndPublish = () =>
    run(async () => {
      if (!view || !table) return
      if (!isValidXml(fetchXml)) throw new Error('FetchXML is not valid XML.')
      if (!isValidXml(layoutXml)) throw new Error('LayoutXML is not valid XML.')

      await client.saveView({ ...view, fetchXml, layoutXml })

      // Add to the selected solution (system views only — personal views
      // aren't solution components).
      let note = ''
      if (solutionName) {
        if (view.kind === 'system') {
          await client.addViewToSolution(view.id, solutionName)
          const sol = solutions.find((s) => s.uniqueName === solutionName)
          note = ` Added to solution "${sol?.friendlyName ?? solutionName}".`
        } else {
          note = " (Personal views can't be added to a solution.)"
        }
      }

      if (view.kind === 'system') {
        await client.publishEntity(table.logicalName)
        setStatus(`Saved and published "${view.name}".${note}`)
      } else {
        setStatus(`Saved personal view "${view.name}".${note}`)
      }
      setOriginal({ fetchXml, layoutXml })
      setViews((prev) =>
        prev.map((v) => (v.id === view.id ? { ...v, fetchXml, layoutXml } : v)),
      )
    })

  const revert = () => {
    setFetchXml(original.fetchXml)
    setLayoutXml(original.layoutXml)
    setStatus('Reverted to last loaded version.')
  }

  return (
    <>
      <header className="app-header">
        <div>
          <h1>Dataverse View Designer</h1>
          <div className="org">{connection.dataverseUrl}</div>
        </div>
        <div className="user-chip">
          <span className={`badge ${acting ? 'personal' : ''}`}>
            {acting ? `👤 as ${acting.userName}` : 'app-only'} ·{' '}
            {connection.tenantId?.slice(0, 8)}…
          </span>
          <label className="acting-as-field">
            <span>Acting as</span>
            <ImpersonationPicker
              current={acting}
              client={client}
              disabled={loading}
              onChange={onActAs}
            />
          </label>
          <button onClick={onDisconnect}>Disconnect</button>
        </div>
      </header>

      {error && (
        <div className="banner error-banner">
          <strong>Error:</strong> {error}
        </div>
      )}

      <div className="toolbar">
        <div className="field">
          <label>Table</label>
          <select
            value={tableName}
            onChange={(e) => onSelectTable(e.target.value)}
            disabled={loading && tables.length === 0}
          >
            <option value="">
              {tables.length ? 'Select a table…' : 'Loading tables…'}
            </option>
            {tables.map((t) => (
              <option key={t.logicalName} value={t.logicalName}>
                {t.displayName} ({t.logicalName})
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label>View</label>
          <select
            value={viewId}
            onChange={(e) => onSelectView(e.target.value)}
            disabled={!tableName}
          >
            <option value="">
              {tableName ? `Select a view… (${views.length})` : 'Pick a table first'}
            </option>
            {views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.kind === 'personal' ? '👤 ' : ''}
                {v.name}
                {v.isDefault ? ' (default)' : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label>Solution (on save)</label>
          <select
            value={solutionName}
            onChange={(e) => setSolutionName(e.target.value)}
            title="When set, saving or copying a system view also adds it to this unmanaged solution"
          >
            <option value="">
              {solutions.length
                ? "Don't add to a solution"
                : 'Loading solutions…'}
            </option>
            {solutions.map((s) => (
              <option key={s.id} value={s.uniqueName}>
                {s.friendlyName} ({s.version})
              </option>
            ))}
          </select>
        </div>

        {tableName && (
          <div className="field" style={{ minWidth: 0 }}>
            <label>&nbsp;</label>
            <div className="row-actions">
              <button
                onClick={refreshViews}
                disabled={loading}
                title="Reload the view list from Dataverse (picks up newly created views) and refresh the selected view when you have no unsaved changes"
              >
                ↻ Refresh views
              </button>
              {personalViews.length > 0 && (
                <button
                  className="danger"
                  onClick={() => setShowViewMgr(true)}
                  disabled={loading}
                  title="Select and delete personal views in bulk"
                >
                  🗑 Delete personal views ({personalViews.length})
                </button>
              )}
            </div>
          </div>
        )}

        {view && (
          <div className="field" style={{ minWidth: 0 }}>
            <label>&nbsp;</label>
            <div className="row-actions">
              <button onClick={reloadView} disabled={loading} title="Discard local changes and fetch the latest view from Dataverse">
                ↻ Reload view
              </button>
              <button
                onClick={renameView}
                disabled={loading}
                title={
                  view.kind === 'system'
                    ? 'Rename this view (publishes the table)'
                    : 'Rename this personal view'
                }
              >
                ✎ Rename
              </button>
              <button
                onClick={() => copyView(view.kind)}
                disabled={loading}
                title={
                  view.kind === 'system'
                    ? 'Create a new system view from the current FetchXML & layout'
                    : 'Create a new personal view from the current FetchXML & layout'
                }
              >
                ⧉ Copy to new {view.kind} view
              </button>
              {view.kind === 'system' && (
                <button
                  onClick={() => copyView('personal')}
                  disabled={loading}
                  title="Create a personal (private) view from the current FetchXML & layout — no publish needed"
                >
                  👤 Copy as personal view
                </button>
              )}
              {view.kind === 'system' && (
                <button
                  onClick={addToSolution}
                  disabled={loading || !solutionName}
                  title={
                    solutionName
                      ? 'Add this view to the selected solution (no re-save)'
                      : 'Pick a solution first to enable this'
                  }
                >
                  ➕ Add to solution
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {view ? (
        <div className="main-grid">
          <div className="panel">
            <div className="panel-title">
              Columns
              <span className={`badge ${view.kind === 'personal' ? 'personal' : ''}`}>
                {view.kind}
              </span>
            </div>
            <ColumnManager
              key={`${view.id}-${reloadKey}`}
              fetchXml={fetchXml}
              layoutXml={layoutXml}
              attributes={attributes}
              primaryIdAttribute={table?.primaryIdAttribute ?? ''}
              onApply={applyColumns}
            />
          </div>

          <div className="panel">
            <div className="tabs">
              <button
                className={tab === 'columns' ? 'active' : ''}
                onClick={() => setTab('columns')}
              >
                Overview
              </button>
              <button
                className={tab === 'fetch' ? 'active' : ''}
                onClick={() => setTab('fetch')}
              >
                FetchXML {isValidXml(fetchXml) ? '' : '⚠'}
              </button>
              <button
                className={tab === 'layout' ? 'active' : ''}
                onClick={() => setTab('layout')}
              >
                LayoutXML {isValidXml(layoutXml) ? '' : '⚠'}
              </button>
            </div>

            {tab === 'columns' && (
              <div className="panel-body">
                <p><strong>{view.name}</strong></p>
                <p className="muted" style={{ fontSize: 13 }}>
                  Table: {table?.displayName} · Type: {view.kind}
                  {view.queryType != null ? ` · querytype ${view.queryType}` : ''}
                  {view.isDefault ? ' · default view' : ''}
                </p>
                <p
                  className="muted"
                  style={{ fontSize: 13, display: 'flex', alignItems: 'center', gap: 8 }}
                >
                  <span>View ID:</span>
                  <code style={{ fontSize: 12 }}>{view.id}</code>
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(view.id)
                      setStatus('Copied view ID to clipboard.')
                    }}
                    title="Copy view ID to clipboard"
                    style={{ padding: '2px 8px', fontSize: 12 }}
                  >
                    Copy
                  </button>
                </p>
                <p className="muted" style={{ fontSize: 13 }}>
                  Use the <strong>Columns</strong> panel on the left to change
                  what's shown, or edit raw XML in the FetchXML / LayoutXML tabs.
                </p>
              </div>
            )}
            {tab === 'fetch' && (
              <div className="editor-wrap">
                <XmlEditor value={fetchXml} onChange={setFetchXml} />
              </div>
            )}
            {tab === 'layout' && (
              <div className="editor-wrap">
                <XmlEditor value={layoutXml} onChange={setLayoutXml} />
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="spinner" style={{ padding: 24 }}>
          {loading
            ? 'Loading…'
            : tableName
              ? 'Select a view to begin.'
              : 'Select a table to begin.'}
        </div>
      )}

      {view && (
        <div className="statusbar">
          {dirty && <span className="dirty-dot" title="Unsaved changes" />}
          <span
            className={
              status.startsWith('Saved') || status.startsWith('Reverted')
                ? 'ok-text'
                : 'muted'
            }
          >
            {status || (dirty ? 'Unsaved changes' : 'No changes')}
          </span>
          <span style={{ flex: 1 }} />
          <button onClick={revert} disabled={!dirty || loading}>
            Revert
          </button>
          <button
            className="primary"
            onClick={saveAndPublish}
            disabled={!dirty || loading}
            title={
              view.kind === 'system'
                ? 'Save the view and publish the table'
                : 'Save the personal view'
            }
          >
            {loading ? 'Working…' : view.kind === 'system' ? 'Save & Publish' : 'Save'}
          </button>
        </div>
      )}

      {showViewMgr && (
        <PersonalViewManager
          views={personalViews}
          busy={loading}
          onDelete={deletePersonalViews}
          onClose={() => setShowViewMgr(false)}
        />
      )}
    </>
  )
}

export default function App() {
  const [connection, setConnection] = useState<ConnectionState | null>(null)
  const [checked, setChecked] = useState(false)

  useEffect(() => {
    getConnection()
      .then((c) => setConnection(c.connected ? c : null))
      .catch(() => setConnection(null))
      .finally(() => setChecked(true))
  }, [])

  const handleDisconnect = async () => {
    await disconnect()
    setConnection(null)
  }

  if (!checked) {
    return <div className="center-screen"><span className="spinner">Loading…</span></div>
  }

  if (!connection?.connected) {
    return <ConnectForm defaultUrl={defaultUrl} onConnected={setConnection} />
  }

  return <Designer connection={connection} onDisconnect={handleDisconnect} />
}
