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
├── App.tsx                      # Webapp root (.m-root) + auth gate + incident stream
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

## Production deployment (Firebase Hosting)

`mise run deploy:technician` builds this app with `VITE_STREAM_ORIGIN` pointing at the backend Cloud Run service and publishes it to the standalone site **https://kaizen-lab-technician.web.app** (`firebase.json` target `technician`). It is a separate site from the team's `kaizen-lab-mobile` deployment, which stays untouched.

`/api/**` is rewritten to `kaizen-backend`; SSE and the Copilot WebSocket connect straight to Cloud Run (Hosting cannot carry them), which is why the site's origins are listed in the backend `CORS_ORIGINS`.

See [docs/deployment-frontend.md](../../docs/deployment-frontend.md#technician-webapp-kaizen-lab-technician) for the full topology.

## Native webapp shell

No device simulation: `App` renders `.m-root`, which fills the browser viewport, and the browser owns the status bar.

- phones — full-bleed column;
- tablets — full-bleed column in portrait and landscape;
- desktop — the same app in a centred 880 px column over the ambient gradient.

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
