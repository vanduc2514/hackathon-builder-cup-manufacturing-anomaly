# =============================================================================
# Kaizen Agent — Technician Webapp Cloud Run Container
# Multi-stage: Vite production build -> unprivileged nginx that serves the SPA
# and proxies /api (REST, SSE, WebSocket) to the Kaizen backend Cloud Run service.
# =============================================================================

# -----------------------------------------------------------------------------
# Stage 1: Build the React + Vite bundle
# Build on the host platform (arm64 Macs included) and only target Cloud Run's
# linux/amd64 for the runtime stage, so cross-builds do not run Node under QEMU.
# -----------------------------------------------------------------------------
FROM --platform=$BUILDPLATFORM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Streams stay on this service's origin so nginx can proxy them to the backend;
# an empty value keeps streamUrl() relative instead of pointing at a second host.
ENV VITE_STREAM_ORIGIN=""

RUN npm run build

# -----------------------------------------------------------------------------
# Stage 2: Production runtime — static files behind nginx
# -----------------------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runner

# The image's entrypoint renders /etc/nginx/templates/*.template into conf.d with envsubst.
COPY nginx.conf.template /etc/nginx/templates/default.conf.template

COPY --from=builder /app/dist /usr/share/nginx/html

# Overridden per environment (Terraform / Cloud Run); local default keeps the health probe alive.
ENV BACKEND_ORIGIN="http://127.0.0.1:8000"

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:8080/health || exit 1
