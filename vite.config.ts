import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { dataverseProxy } from './server/dataverseProxy'

// Dataverse auth (client-credentials) and Web API proxying are handled
// server-side by the dataverseProxy plugin — see server/dataverseProxy.ts.
// This keeps the client secret out of the browser and avoids CORS.
export default defineConfig({
  plugins: [react(), dataverseProxy()],
  server: {
    port: 5173,
  },
})
