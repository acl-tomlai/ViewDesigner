import { useMemo, useState } from 'react'
import type { AttributeInfo, LayoutCell } from '../types'
import {
  applyColumns,
  getFetchAttributes,
  getFetchLinkedAttributes,
  getLayoutCells,
} from '../utils/viewXml'

interface Props {
  fetchXml: string
  layoutXml: string
  attributes: AttributeInfo[]
  primaryIdAttribute: string
  onApply: (fetchXml: string, layoutXml: string) => void
}

/**
 * Visual editor for the columns shown in a view. Reads the current LayoutXML,
 * lets the user reorder / resize / add / remove columns, then regenerates both
 * the LayoutXML and FetchXML on "Apply to XML".
 */
export default function ColumnManager({
  fetchXml,
  layoutXml,
  attributes,
  primaryIdAttribute,
  onApply,
}: Props) {
  const [cells, setCells] = useState<LayoutCell[]>(() =>
    getLayoutCells(layoutXml),
  )
  const [addName, setAddName] = useState('')

  const labelFor = useMemo(() => {
    const map = new Map(attributes.map((a) => [a.logicalName, a.displayName]))
    return (logical: string) => map.get(logical) ?? logical
  }, [attributes])

  const present = new Set(cells.map((c) => c.name))
  const available = attributes.filter((a) => !present.has(a.logicalName))

  // FetchXML attributes (primary entity + aliased link-entities) that are
  // selected but not yet shown as grid columns.
  const fetchNotInLayout = [
    ...getFetchAttributes(fetchXml).filter((a) => a !== primaryIdAttribute),
    ...getFetchLinkedAttributes(fetchXml).map((l) => l.cellName),
  ].filter((name, i, arr) => !present.has(name) && arr.indexOf(name) === i)

  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= cells.length) return
    const next = [...cells]
    ;[next[i], next[j]] = [next[j], next[i]]
    setCells(next)
  }

  const remove = (i: number) => setCells(cells.filter((_, idx) => idx !== i))

  const setWidth = (i: number, width: number) =>
    setCells(cells.map((c, idx) => (idx === i ? { ...c, width } : c)))

  const add = () => {
    if (!addName) return
    setCells([...cells, { name: addName, width: 120 }])
    setAddName('')
  }

  const addFromFetch = () => {
    if (!fetchNotInLayout.length) return
    setCells([
      ...cells,
      ...fetchNotInLayout.map((name) => ({ name, width: 120 })),
    ])
  }

  const apply = () => {
    const result = applyColumns(fetchXml, layoutXml, cells, primaryIdAttribute)
    onApply(result.fetchXml, result.layoutXml)
  }

  return (
    <div className="panel-body">
      <p className="muted" style={{ marginTop: 0 }}>
        Reorder, resize, add or remove the columns shown in the grid. Click{' '}
        <strong>Apply to XML</strong> to write changes into the FetchXML &amp;
        LayoutXML, then publish.
      </p>

      <ul className="col-list">
        {cells.map((c, i) => (
          <li className="col-row" key={`${c.name}-${i}`}>
            <div className="reorder">
              <button onClick={() => move(i, -1)} disabled={i === 0} title="Move up">
                ▲
              </button>
              <button
                onClick={() => move(i, 1)}
                disabled={i === cells.length - 1}
                title="Move down"
              >
                ▼
              </button>
            </div>
            <div className="name">
              {labelFor(c.name)}
              <small>
                {c.name}
                {c.name.includes('.') ? ' · linked' : ''}
              </small>
            </div>
            <input
              type="number"
              min={25}
              value={c.width}
              onChange={(e) => setWidth(i, Number(e.target.value))}
              title="Column width (px)"
            />
            <button className="danger" onClick={() => remove(i)} title="Remove column">
              ✕
            </button>
          </li>
        ))}
        {cells.length === 0 && <li className="muted" style={{ padding: 8 }}>No columns.</li>}
      </ul>

      <div className="add-col">
        <select value={addName} onChange={(e) => setAddName(e.target.value)}>
          <option value="">+ Add column…</option>
          {available.map((a) => (
            <option key={a.logicalName} value={a.logicalName}>
              {a.displayName} ({a.logicalName})
            </option>
          ))}
        </select>
        <button onClick={add} disabled={!addName}>
          Add
        </button>
      </div>

      <button
        style={{ marginTop: 8, width: '100%' }}
        onClick={addFromFetch}
        disabled={!fetchNotInLayout.length}
        title="Add every FetchXML attribute that isn't already a grid column"
      >
        ⇩ Add columns from FetchXML
        {fetchNotInLayout.length ? ` (${fetchNotInLayout.length})` : ''}
      </button>

      <div className="row-actions" style={{ marginTop: 16 }}>
        <button className="primary" onClick={apply}>
          Apply to XML
        </button>
        <button onClick={() => setCells(getLayoutCells(layoutXml))}>
          Reload from XML
        </button>
      </div>
    </div>
  )
}
