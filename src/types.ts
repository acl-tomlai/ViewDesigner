export interface TableInfo {
  logicalName: string
  displayName: string
  entitySetName: string
  objectTypeCode: number | null
  primaryIdAttribute: string
  primaryNameAttribute: string
}

export interface AttributeInfo {
  logicalName: string
  displayName: string
  attributeType: string
  isValidForRead: boolean
}

/** A Dataverse user that the app-only connection can impersonate. */
export interface SystemUser {
  id: string
  fullName: string
  domainName: string
  email: string
}

/** An unmanaged solution a system view can be added to. */
export interface SolutionInfo {
  id: string
  uniqueName: string
  friendlyName: string
  version: string
}

export type ViewKind = 'system' | 'personal'

export interface ViewInfo {
  id: string
  name: string
  kind: ViewKind
  /** savedquery.querytype (system views only) */
  queryType: number | null
  isDefault: boolean
  isCustomizable: boolean
  returnedTypeCode: string
  fetchXml: string
  layoutXml: string
}

/** A single visible grid column derived from layoutxml <cell>. */
export interface LayoutCell {
  name: string
  width: number
  /** present when the cell points at a column on a related/linked entity */
  isHidden?: boolean
}
