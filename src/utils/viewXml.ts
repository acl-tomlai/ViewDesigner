import type { LayoutCell } from '../types'

const parser = new DOMParser()
const serializer = new XMLSerializer()

function parse(xml: string): Document {
  return parser.parseFromString(xml, 'application/xml')
}

function hasParseError(doc: Document): boolean {
  return doc.getElementsByTagName('parsererror').length > 0
}

/** Pretty-print XML with 2-space indentation. */
export function formatXml(xml: string): string {
  const doc = parse(xml)
  if (hasParseError(doc)) return xml
  const raw = serializer.serializeToString(doc)
  let formatted = ''
  let indent = 0
  raw
    .replace(/>\s*</g, '>\n<')
    .split('\n')
    .forEach((line) => {
      if (/^<\/\w/.test(line)) indent = Math.max(indent - 1, 0)
      formatted += '  '.repeat(indent) + line + '\n'
      if (/^<\w[^>]*[^/]>$/.test(line) && !/^<.*<\/.*>$/.test(line)) indent++
    })
  return formatted.trim()
}

export function isValidXml(xml: string): boolean {
  if (!xml.trim()) return false
  return !hasParseError(parse(xml))
}

/** The primary `<entity>` element under `<fetch>` (not a link-entity). */
function getMainEntity(doc: Document): Element | null {
  const fetch = doc.querySelector('fetch')
  if (!fetch) return null
  return Array.from(fetch.children).find((c) => c.tagName === 'entity') ?? null
}

/** Logical name of the table the view targets. */
export function getEntityName(fetchXml: string): string | null {
  const doc = parse(fetchXml)
  if (hasParseError(doc)) return null
  return getMainEntity(doc)?.getAttribute('name') ?? null
}

/** Attribute names selected directly on the primary entity in the FetchXML. */
export function getFetchAttributes(fetchXml: string): string[] {
  const doc = parse(fetchXml)
  if (hasParseError(doc)) return []
  const entity = getMainEntity(doc)
  if (!entity) return []
  return Array.from(entity.children)
    .filter((c) => c.tagName === 'attribute')
    .map((c) => c.getAttribute('name') ?? '')
    .filter(Boolean)
}

export interface FetchLinkedAttribute {
  alias: string
  attribute: string
  linkEntity: string
  /** Layout cell name: `${alias}.${attribute}`. */
  cellName: string
}

/**
 * Attributes selected under `<link-entity>` joins (any nesting depth). Only
 * those with an explicit `alias` are returned, because a layout cell must
 * reference the alias to display the linked column.
 */
export function getFetchLinkedAttributes(fetchXml: string): FetchLinkedAttribute[] {
  const doc = parse(fetchXml)
  if (hasParseError(doc)) return []
  const entity = getMainEntity(doc)
  if (!entity) return []

  const results: FetchLinkedAttribute[] = []
  const walk = (parent: Element) => {
    Array.from(parent.children)
      .filter((c) => c.tagName === 'link-entity')
      .forEach((link) => {
        const alias = link.getAttribute('alias') ?? ''
        const linkEntity = link.getAttribute('name') ?? ''
        if (alias) {
          Array.from(link.children)
            .filter((c) => c.tagName === 'attribute')
            .forEach((attr) => {
              const name = attr.getAttribute('name') ?? ''
              if (name) {
                results.push({
                  alias,
                  attribute: name,
                  linkEntity,
                  cellName: `${alias}.${name}`,
                })
              }
            })
        }
        walk(link) // nested joins
      })
  }
  walk(entity)
  return results
}

/** Visible grid columns from the LayoutXML, in display order. */
export function getLayoutCells(layoutXml: string): LayoutCell[] {
  const doc = parse(layoutXml)
  if (hasParseError(doc)) return []
  const row = doc.querySelector('grid row') ?? doc.querySelector('row')
  if (!row) return []
  return Array.from(row.children)
    .filter((c) => c.tagName === 'cell')
    .map((c) => ({
      name: c.getAttribute('name') ?? '',
      width: Number(c.getAttribute('width') ?? '100'),
      isHidden: c.getAttribute('ishidden') === '1',
    }))
    .filter((c) => c.name)
}

/**
 * Rebuilds both LayoutXML cells and FetchXML attributes from the desired column
 * set (ordered). Same-entity columns (no dot in the name) are synced into the
 * FetchXML; linked-entity columns (alias.attr) are preserved in layout only.
 * The primary id attribute is always kept in the fetch.
 */
export function applyColumns(
  fetchXml: string,
  layoutXml: string,
  columns: LayoutCell[],
  primaryIdAttribute: string,
): { fetchXml: string; layoutXml: string } {
  // --- LayoutXML: rebuild the <row> -----------------------------------------
  const layoutDoc = parse(layoutXml)
  let newLayout = layoutXml
  if (!hasParseError(layoutDoc)) {
    const row = layoutDoc.querySelector('grid row') ?? layoutDoc.querySelector('row')
    if (row) {
      while (row.firstChild) row.removeChild(row.firstChild)
      columns.forEach((col) => {
        const cell = layoutDoc.createElement('cell')
        cell.setAttribute('name', col.name)
        cell.setAttribute('width', String(col.width || 100))
        if (col.isHidden) cell.setAttribute('ishidden', '1')
        row.appendChild(cell)
      })
      newLayout = serializer.serializeToString(layoutDoc)
    }
  }

  // --- FetchXML: sync same-entity <attribute> elements ----------------------
  const fetchDoc = parse(fetchXml)
  let newFetch = fetchXml
  if (!hasParseError(fetchDoc)) {
    const entity = getMainEntity(fetchDoc)
    if (entity) {
      Array.from(entity.children)
        .filter((c) => c.tagName === 'attribute')
        .forEach((c) => entity.removeChild(c))

      const wanted = new Set<string>()
      columns
        .map((c) => c.name)
        .filter((n) => !n.includes('.')) // linked columns live under link-entity
        .forEach((n) => wanted.add(n))
      wanted.add(primaryIdAttribute)

      // Insert attributes ahead of order/filter/link-entity for valid FetchXML.
      const anchor = Array.from(entity.children).find((c) =>
        ['order', 'filter', 'link-entity'].includes(c.tagName),
      )
      wanted.forEach((name) => {
        const attr = fetchDoc.createElement('attribute')
        attr.setAttribute('name', name)
        if (anchor) entity.insertBefore(attr, anchor)
        else entity.appendChild(attr)
      })
      newFetch = serializer.serializeToString(fetchDoc)
    }
  }

  return { fetchXml: formatXml(newFetch), layoutXml: formatXml(newLayout) }
}
