# Kaizen Agent — Technician Mobile App

React + Vite + TypeScript mobile app for the specialist who repairs the machine. It is the technician-side companion to the plant dashboard in `apps/web/`.

## Development

```bash
mise run install:mobile && mise run mobile   # Vite dev server on :3001
mise run mobile:typecheck                    # tsc --noEmit
mise run mobile:build                        # tsc + vite build -> dist/

# or with plain npm
cd apps/mobile && npm install && npm run dev
```

`/api/*` is proxied to the FastAPI backend at `$API_PROXY_TARGET` (default `http://localhost:8000`, see `vite.config.ts`). Always use relative URLs in code. Start the backend first (`mise run backend`) to get live incident updates.

## Layout

```
src/
├── App.tsx                      # Opens the incident stream, renders the device frame
├── api/kaizenApi.ts             # fetch wrappers for /api/* (relative URLs)
├── hooks/
│   ├── useIncidentStream.ts     # SSE + snapshot, reconnect, connection state
│   ├── useTelemetry.ts          # /api/telemetry/baseline + /history for the suspect machine
│   ├── useGeminiLive.ts         # Technician Copilot over WS /api/gemini-live/ws
│   └── useCamera.ts             # getUserMedia rear camera + frame grab
├── types/
│   ├── index.ts                 # Backend model mirrors (IncidentState, ...)
│   └── mobile.ts                # App-only types (WorkOrder, EvidenceItem, ...)
└── components/mobile/
    ├── MobileApp.tsx            # Shell: tabs, Work List navigation stack, shared state
    ├── mobileData.ts            # Demo data + buildLiveOrder() (incident → work order)
    ├── MobileWork*.tsx          # Work List and status screens
    ├── MobileEvidence*.tsx      # Field evidence request and capture
    ├── MobileFix*.tsx           # Repair brief and live repair guide
    └── mobile.css
```

## Production deployment (Cloud Run)

`mise run deploy:technician` builds `apps/mobile/Dockerfile` (Vite build → unprivileged nginx, linux/amd64) and rolls the Terraform-managed `kaizen-technician` Cloud Run service. The URL is `terraform -chdir=infra/terraform output -raw technician_service_url`.

The container is self-contained: nginx serves the SPA and proxies `/api/` (REST, SSE, the Gemini Live WebSocket) to the backend Cloud Run URI in `BACKEND_ORIGIN`, so the deployed app is fully same-origin and the bundle is built with an empty `VITE_STREAM_ORIGIN`. `GET /health` is the Cloud Run probe path (Cloud Run's front end reserves `/healthz`).

See [docs/deployment-frontend.md](../../docs/deployment-frontend.md#technician-webapp-on-cloud-run-kaizen-technician) for the full topology.

## Responsive shell

`MobileDeviceFrame` renders the same components for every viewport:

- phones (`max-width: 540px`) — full-bleed with safe-area insets;
- tablets (`max-width: 1024px` or any coarse pointer) — full-height 720 px column, portrait and landscape;
- desktop — the demo iPhone chassis used by the presentation pages.

`public/manifest.webmanifest` enables standalone "Add to Home Screen" on phones and tablets.

## Backend connection (current state)

- Reads: `GET /api/incidents/current`, SSE `/api/incidents/stream` (alternates with `/events`), `/api/copilot/manuals/{machine_id}`, `/api/telemetry/baseline`, `/api/telemetry/history`, `/api/gemini-live/status|session|sessions` and `WS /api/gemini-live/ws` (the Vite proxy has `ws: true`).
- Writes: `POST /api/incidents/evidence`, only while the incident is `awaiting_evidence`.
- The live incident is its own work order (badge Live). Demo orders (badge Demo), the AI Helper and settings are local only.
- Full gap list: [BACKEND_FRONTEND_GAPS.md](BACKEND_FRONTEND_GAPS.md).

## Design docs

- [mobile_design.md](mobile_design.md) — technician app screens and backend needs
- [web_design.md](web_design.md) — desktop dashboard design
- `.stitch/` — Stitch design exports (screens, HTML, PNG)
