import type {
  AttributeInfo,
  SolutionInfo,
  SystemUser,
  TableInfo,
  ViewInfo,
  ViewKind,
} from '../types'

/**
 * All requests go through the Vite dev proxy (`/dataverse` -> org URL) to avoid
 * the browser CORS restriction on the Dataverse Web API.
 */
const API_ROOT = '/dataverse/api/data/v9.2'

/**
 * Talks to the Dataverse Web API through the local dev-server proxy
 * (`/dataverse/*`). The proxy adds the Authorization header server-side using
 * the client-credentials token, so no token handling happens in the browser.
 */
export class DataverseClient {
  private async request<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'OData-MaxVersion': '4.0',
      'OData-Version': '4.0',
      ...(init.headers as Record<string, string>),
    }
    if (init.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json'
    }

    const res = await fetch(`${API_ROOT}${path}`, { ...init, headers })

    if (!res.ok) {
      let detail = `${res.status} ${res.statusText}`
      try {
        const body = await res.json()
        detail = body?.error?.message ?? detail
      } catch {
        /* non-JSON error body */
      }
      throw new Error(detail)
    }

    if (res.status === 204) return undefined as T
    const text = await res.text()
    return text ? (JSON.parse(text) as T) : (undefined as T)
  }

  // --- Tables ---------------------------------------------------------------

  async getTables(): Promise<TableInfo[]> {
    const select =
      '$select=LogicalName,EntitySetName,ObjectTypeCode,PrimaryIdAttribute,PrimaryNameAttribute,DisplayName'
    const filter =
      "$filter=IsValidForAdvancedFind eq true and IsIntersect eq false"
    const data = await this.request<{ value: any[] }>(
      `/EntityDefinitions?${select}&${filter}`,
    )
    return data.value
      .map((e) => ({
        logicalName: e.LogicalName as string,
        entitySetName: e.EntitySetName as string,
        objectTypeCode: (e.ObjectTypeCode as number) ?? null,
        primaryIdAttribute: e.PrimaryIdAttribute as string,
        primaryNameAttribute: e.PrimaryNameAttribute as string,
        displayName:
          e.DisplayName?.UserLocalizedLabel?.Label || (e.LogicalName as string),
      }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
  }

  // --- Attributes (for the column picker) -----------------------------------

  async getAttributes(logicalName: string): Promise<AttributeInfo[]> {
    const select =
      '$select=LogicalName,AttributeType,IsValidForRead,DisplayName'
    const data = await this.request<{ value: any[] }>(
      `/EntityDefinitions(LogicalName='${logicalName}')/Attributes?${select}`,
    )
    return data.value
      .map((a) => ({
        logicalName: a.LogicalName as string,
        attributeType: a.AttributeType as string,
        isValidForRead: Boolean(a.IsValidForRead),
        displayName:
          a.DisplayName?.UserLocalizedLabel?.Label || (a.LogicalName as string),
      }))
      .filter((a) => a.isValidForRead)
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
  }

  // --- Users (impersonation picker) -----------------------------------------

  /**
   * Enabled, interactive users that the app-only connection can impersonate.
   * Application users (`applicationid` set) are excluded — impersonating them
   * is meaningless.
   */
  async getUsers(): Promise<SystemUser[]> {
    const select =
      '$select=systemuserid,fullname,domainname,internalemailaddress'
    const filter = '$filter=isdisabled eq false and applicationid eq null'
    const data = await this.request<{ value: any[] }>(
      `/systemusers?${select}&${filter}&$orderby=fullname`,
    )
    return data.value.map((u) => ({
      id: u.systemuserid as string,
      fullName: (u.fullname as string) || (u.domainname as string) || u.systemuserid,
      domainName: (u.domainname as string) || '',
      email: (u.internalemailaddress as string) || '',
    }))
  }

  // --- Solutions ------------------------------------------------------------

  /** Unmanaged, visible solutions a system view can be added to. */
  async getSolutions(): Promise<SolutionInfo[]> {
    const select = '$select=solutionid,uniquename,friendlyname,version'
    const filter = '$filter=ismanaged eq false and isvisible eq true'
    const data = await this.request<{ value: any[] }>(
      `/solutions?${select}&${filter}&$orderby=friendlyname`,
    )
    return data.value
      .map((s) => ({
        id: s.solutionid as string,
        uniqueName: s.uniquename as string,
        friendlyName: (s.friendlyname as string) || (s.uniquename as string),
        version: s.version as string,
      }))
      // 'Active' is the internal default-solution alias; not a real target.
      .filter((s) => s.uniqueName !== 'Active')
  }

  /** Add a system view (savedquery, component type 26) to an unmanaged solution. */
  async addViewToSolution(
    viewId: string,
    solutionUniqueName: string,
  ): Promise<void> {
    await this.request('/AddSolutionComponent', {
      method: 'POST',
      body: JSON.stringify({
        ComponentId: viewId,
        ComponentType: 26, // Saved Query
        SolutionUniqueName: solutionUniqueName,
        AddRequiredComponents: false,
      }),
    })
  }

  // --- Views ----------------------------------------------------------------

  async getViews(returnedTypeCode: string): Promise<ViewInfo[]> {
    const sysSelect =
      '$select=savedqueryid,name,querytype,isdefault,iscustomizable,returnedtypecode,fetchxml,layoutxml'
    const sysFilter = `$filter=returnedtypecode eq '${returnedTypeCode}' and fetchxml ne null`
    const sys = await this.request<{ value: any[] }>(
      `/savedqueries?${sysSelect}&${sysFilter}&$orderby=name`,
    )

    const usrSelect =
      '$select=userqueryid,name,returnedtypecode,fetchxml,layoutxml'
    const usrFilter = `$filter=returnedtypecode eq '${returnedTypeCode}' and fetchxml ne null`
    const usr = await this.request<{ value: any[] }>(
      `/userqueries?${usrSelect}&${usrFilter}&$orderby=name`,
    )

    const systemViews: ViewInfo[] = sys.value.map((v) => ({
      id: v.savedqueryid,
      name: v.name,
      kind: 'system',
      queryType: v.querytype ?? null,
      isDefault: Boolean(v.isdefault),
      isCustomizable: v.iscustomizable?.Value ?? true,
      returnedTypeCode: v.returnedtypecode,
      fetchXml: v.fetchxml ?? '',
      layoutXml: v.layoutxml ?? '',
    }))

    const personalViews: ViewInfo[] = usr.value.map((v) => ({
      id: v.userqueryid,
      name: v.name,
      kind: 'personal',
      queryType: null,
      isDefault: false,
      isCustomizable: true,
      returnedTypeCode: v.returnedtypecode,
      fetchXml: v.fetchxml ?? '',
      layoutXml: v.layoutxml ?? '',
    }))

    return [...systemViews, ...personalViews]
  }

  /** Re-fetch a single view's current state from Dataverse. */
  async getView(id: string, kind: ViewKind): Promise<ViewInfo> {
    if (kind === 'system') {
      const select =
        '$select=savedqueryid,name,querytype,isdefault,iscustomizable,returnedtypecode,fetchxml,layoutxml'
      const v = await this.request<any>(`/savedqueries(${id})?${select}`)
      return {
        id: v.savedqueryid,
        name: v.name,
        kind: 'system',
        queryType: v.querytype ?? null,
        isDefault: Boolean(v.isdefault),
        isCustomizable: v.iscustomizable?.Value ?? true,
        returnedTypeCode: v.returnedtypecode,
        fetchXml: v.fetchxml ?? '',
        layoutXml: v.layoutxml ?? '',
      }
    }
    const select = '$select=userqueryid,name,returnedtypecode,fetchxml,layoutxml'
    const v = await this.request<any>(`/userqueries(${id})?${select}`)
    return {
      id: v.userqueryid,
      name: v.name,
      kind: 'personal',
      queryType: null,
      isDefault: false,
      isCustomizable: true,
      returnedTypeCode: v.returnedtypecode,
      fetchXml: v.fetchxml ?? '',
      layoutXml: v.layoutxml ?? '',
    }
  }

  /** Create a new view (copy) and return its id. */
  async createView(input: {
    name: string
    returnedTypeCode: string
    fetchXml: string
    layoutXml: string
    kind: ViewKind
    queryType?: number | null
  }): Promise<string> {
    const headers = { Prefer: 'return=representation' }
    if (input.kind === 'system') {
      const body = {
        name: input.name,
        returnedtypecode: input.returnedTypeCode,
        fetchxml: input.fetchXml,
        layoutxml: input.layoutXml,
        querytype: input.queryType ?? 0,
      }
      const res = await this.request<any>('/savedqueries', {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      })
      return res.savedqueryid
    }
    const body = {
      name: input.name,
      returnedtypecode: input.returnedTypeCode,
      fetchxml: input.fetchXml,
      layoutxml: input.layoutXml,
      querytype: 0,
    }
    const res = await this.request<any>('/userqueries', {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    })
    return res.userqueryid
  }

  // --- Save & publish -------------------------------------------------------

  async saveView(view: ViewInfo): Promise<void> {
    const entitySet = view.kind === 'system' ? 'savedqueries' : 'userqueries'
    await this.request(`/${entitySet}(${view.id})`, {
      method: 'PATCH',
      body: JSON.stringify({
        fetchxml: view.fetchXml,
        layoutxml: view.layoutXml,
      }),
    })
  }

  /** Rename a view (changes only the `name`; leaves fetch/layout untouched). */
  async renameView(view: ViewInfo, name: string): Promise<void> {
    const entitySet = view.kind === 'system' ? 'savedqueries' : 'userqueries'
    await this.request(`/${entitySet}(${view.id})`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    })
  }

  /** Delete a personal view (userquery). System views are not deletable here. */
  async deletePersonalView(id: string): Promise<void> {
    await this.request(`/userqueries(${id})`, { method: 'DELETE' })
  }

  /** Publishes a single entity so view changes go live. */
  async publishEntity(logicalName: string): Promise<void> {
    const parameterXml = `<importexportxml><entities><entity>${logicalName}</entity></entities></importexportxml>`
    await this.request('/PublishXml', {
      method: 'POST',
      body: JSON.stringify({ ParameterXml: parameterXml }),
    })
  }

  async whoAmI(): Promise<{ UserId: string }> {
    return this.request('/WhoAmI')
  }
}
