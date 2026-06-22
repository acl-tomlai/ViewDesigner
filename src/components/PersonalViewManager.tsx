import { useState } from 'react'
import type { ViewInfo } from '../types'

interface Props {
  /** Personal views for the current table. */
  views: ViewInfo[]
  busy?: boolean
  onDelete: (ids: string[]) => void
  onClose: () => void
}

/**
 * Modal for selecting and bulk-deleting personal views (userqueries). Only
 * personal views are passed in — system views can't be deleted here.
 */
export default function PersonalViewManager({
  views,
  busy,
  onDelete,
  onClose,
}: Props) {
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const allSelected = views.length > 0 && selected.size === views.length
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(views.map((v) => v.id)))

  const count = selected.size

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Delete personal views</h2>
          <button onClick={onClose} title="Close">
            ✕
          </button>
        </div>

        <div className="modal-body">
          {views.length === 0 ? (
            <p className="muted">No personal views for this table.</p>
          ) : (
            <>
              <label className="vm-row vm-head">
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={toggleAll}
                />
                <span>Select all ({views.length})</span>
              </label>
              {views.map((v) => (
                <label key={v.id} className="vm-row">
                  <input
                    type="checkbox"
                    checked={selected.has(v.id)}
                    onChange={() => toggle(v.id)}
                  />
                  <span style={{ flex: 1 }}>👤 {v.name}</span>
                </label>
              ))}
            </>
          )}
        </div>

        <div className="modal-actions">
          <span className="muted" style={{ flex: 1 }}>
            {count} selected
          </span>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button
            className="danger"
            disabled={busy || count === 0}
            onClick={() => onDelete([...selected])}
          >
            {busy ? 'Deleting…' : `Delete ${count} view${count === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>
  )
}
