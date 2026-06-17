# Dataverse View Designer

A React + Vite web app to **inspect, edit and publish Dataverse views**. Connect
to any environment with an **application (client) ID + secret**, pick a table,
choose a system or personal view, inspect/edit its **FetchXML** and
**LayoutXML**, visually manage which **columns** appear, then **save & publish**
the changes back to Dataverse.

---

## Quick start

```powershell
npm install
copy .env.example .env   # optional: pre-fills the environment URL field
npm run dev
```

Open http://localhost:5173. On the **Connect** screen enter:

- **Environment URL** — e.g. `https://imxdev.crm6.dynamics.com`
- **Application (client) ID** — your Entra app registration
- **Client secret** — a secret value for that app registration

The Tenant ID is auto-detected from the environment URL (override it under
*Advanced* if detection fails).

---

## Authentication (app-only / S2S)

This app uses the OAuth **client-credentials** grant (Server-to-Server). For it
to work you need, once, in the target environment:

1. **Entra app registration** with a **client secret**
   (*Certificates & secrets → New client secret*).
2. An **application user** in Dataverse mapped to that app registration, with a
   security role granting access to the views/tables you want to edit:
   *Power Platform admin center → Environment → Settings → Users + permissions →
   Application users → New app user* → pick the app → assign a security role
   (e.g. *System Customizer* to edit & publish views).

> **Why the secret never touches the browser:** a client secret in a SPA bundle
> would be readable by anyone, and neither the AAD token endpoint nor the
> Dataverse Web API allow browser CORS. So the secret is POSTed once to the local
> dev server ([server/dataverseProxy.ts](server/dataverseProxy.ts)), which does
> the token exchange and proxies all `/dataverse/*` calls with the bearer token.
> It is held in server memory only — never written to disk, never returned to the
> browser.

### Acting as a user (personal views)

Under app-only auth the token *is* the application user, so `userqueries`
(personal views) resolve to the **app user's** own views — almost never what you
want. Use the **Acting as** picker in the header to impersonate a real user: the
proxy then adds an `MSCRMCallerID` header so every Dataverse call — listing
tables/views, reading and **saving personal views** — runs as that user.

> The application user's security role needs the **Act on Behalf of Another
> User** privilege (`prvActOnBehalfOfAnotherUser`, on the *Miscellaneous
> Privileges* tab) for impersonation to be allowed. Without it, calls fail with a
> privilege error once a user is selected.

---

## How it works

| Concern | Approach |
| --- | --- |
| **Auth** | Client-credentials token from `login.microsoftonline.com/{tenant}/oauth2/v2.0/token`, scope `{env}/.default`, done server-side. |
| **CORS** | All `/dataverse/*` calls are proxied through the Vite dev-server middleware, which injects the `Authorization` header. |
| **Tables** | `GET /EntityDefinitions` (filtered to advanced-find-valid tables). |
| **Views** | System views from `savedqueries`, personal views from `userqueries`. |
| **Columns** | Parsed from `layoutxml` `<cell>` elements; synced into `fetchxml` `<attribute>` elements on apply. |
| **Publish** | `PATCH` the view, then `POST /PublishXml` for system views (personal views take effect on save). |

### Editing a view

1. *(optional)* **Acting as** → impersonate a user to work with their personal
   views (see *Acting as a user* above).
2. **Table** → pick the table.
3. **View** → pick a system (shared) or 👤 personal view.
4. Use the **Columns** panel to reorder / resize / add / remove columns, then
   **Apply to XML**. Or edit **FetchXML / LayoutXML** directly in the editors.
5. **Save & Publish** (system) or **Save** (personal) in the status bar.

A ⚠ on a tab means that XML is currently invalid and saving is blocked.

---

## Connection troubleshooting

| Error | Cause / fix |
| --- | --- |
| `AADSTS7000215` (invalid client secret) | Wrong/expired secret. Use the secret **value** (not the secret ID); regenerate if expired. |
| `AADSTS700016` (app not found) | Client ID wrong for this tenant, or app not in the same tenant as the environment. |
| `401` on Dataverse calls | The app registration has no **application user** / security role in this environment (see above). |
| "Could not auto-detect the tenant" | Enter the Tenant ID manually under *Advanced*. |
| `403` on Save / Publish | The application user's security role lacks write/publish on that table. |
| `principal ... is missing prvActOnBehalfOfAnotherUser` | Selected a user in **Acting as** but the app user can't impersonate — add the *Act on Behalf of Another User* privilege to its role, or switch back to *App user*. |

---

## Scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the dev server (with auth proxy) on :5173. |
| `npm run build` | Type-check and produce a production build in `dist/`. |
| `npm run preview` | Preview the production build locally. |
| `npm run typecheck` | Type-check only. |

> **Where the backend lives:** in local dev, auth + proxy run inside the Vite
> dev server ([server/dataverseProxy.ts](server/dataverseProxy.ts)). In
> production they run in the Cloudflare Pages middleware
> ([functions/_middleware.ts](functions/_middleware.ts)). Both hold the secret
> server-side and forward `/dataverse/*` — the secret is never shipped to the
> browser.

---

## Deploy free on Cloudflare Pages

The same app runs hosted with no local server. The Vite build produces the
static SPA in `dist/`, and [functions/_middleware.ts](functions/_middleware.ts)
is the serverless equivalent of the dev proxy — Pages picks it up automatically.

Because Pages Functions are stateless between requests, the connection (incl.
the client secret) is stored in an **AES-GCM encrypted, HttpOnly, Secure
cookie** instead of server memory. You still enter your credentials on the
Connect screen exactly as in dev; the secret is encrypted into the cookie and
never readable by the browser.

**One-time setup**

1. Push this repo to GitHub/GitLab.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com) → **Workers &
   Pages → Create → Pages → Connect to Git**, pick the repo.
3. Build settings (auto-detected from [wrangler.toml](wrangler.toml), but
   confirm):
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
4. Add an encryption secret used to seal the session cookie — pick any long
   random string:
   - Dashboard: **Settings → Variables and Secrets → Add → Secret**, name
     `SESSION_SECRET`.
   - or CLI: `npx wrangler pages secret put SESSION_SECRET`
5. Deploy. Every push thereafter redeploys automatically.

**CLI alternative** (no Git): `npm run build` then
`npx wrangler pages deploy dist`.

> **Lock it down.** The deployed URL shows the Connect screen to anyone who
> finds it (they can't do anything without valid Dataverse credentials), but
> since this tool edits live data you should still gate it — e.g. **Cloudflare
> Access** (free for personal use) to require a login on the URL.

---

## Safety notes

- **Save & Publish writes to live Dataverse.** Test against a dev/sandbox
  environment before touching UAT/PROD.
- Editing a managed/locked system view may fail server-side if it isn't
  customizable — the error is surfaced in the red banner.
- The **Revert** button restores the last loaded version within the session.
