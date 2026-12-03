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

## Device frame and PWA

- Phones, tablets (any window up to 1024 px wide, or a touch-only screen of any size) and the installed app show the app full-screen. Only a desktop browser with a mouse wraps it in the iPhone-style demo frame (`MobileDeviceFrame.tsx`).
- The production build is an installable PWA (`vite-plugin-pwa`, config in `vite.config.ts`): a web app manifest, icons `public/pwa-*.png` and a Workbox service worker that precaches the app shell and updates itself. `/api/*` (REST, SSE, Gemini Live WebSocket) is never served from the cache. Install it from the browser menu: "Add to Home Screen" on iOS Safari, "Install app" on Android Chrome. The service worker is only active in `npm run build` / `npm run preview` output, not in the dev server.

## Layout

```
src/
├── App.tsx                      # Opens the incident stream, renders the device frame
├── api/kaizenApi.ts             # fetch wrappers for /api/* (relative URLs)
├── hooks/
│   ├── useIncidentStream.ts     # SSE + snapshot, reconnect, connection state
│   ├── useTelemetry.ts          # /api/telemetry/baseline + /history for the suspect machine
│   ├── useGeminiLive.ts         # Technician Copilot over WS /api/gemini-live/ws
│   ├── useCopilotLive.ts        # Copilot live mode (voice call) over WS /api/gemini-live/voice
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

## Backend connection (current state)

- Reads: `GET /api/incidents/current`, SSE `/api/incidents/stream` (alternates with `/events`), `/api/copilot/manuals/{machine_id}`, `/api/telemetry/baseline`, `/api/telemetry/history`, `/api/gemini-live/status|session|sessions` `WS /api/gemini-live/ws` and `WS /api/gemini-live/voice` (the Vite proxy has `ws: true`).
- Writes: `POST /api/incidents/evidence`, only while the incident is `awaiting_evidence`.
- The live incident is its own work order (badge Live). Demo orders (badge Demo), the AI Helper and settings are local only.
- Full gap list: [BACKEND_FRONTEND_GAPS.md](BACKEND_FRONTEND_GAPS.md).

## Design docs

- [mobile_design.md](mobile_design.md) — technician app screens and backend needs
- [web_design.md](web_design.md) — desktop dashboard design
- `.stitch/` — Stitch design exports (screens, HTML, PNG)
