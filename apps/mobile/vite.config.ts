/// <reference types="vitest" />
// Vite configuration for the technician mobile app: serves on :3001, proxies /api requests (HTTP, SSE and the Gemini Live WebSocket) to the FastAPI backend, and builds the installable PWA (manifest + service worker).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:8000';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      manifest: {
        name: 'kAIzen Technician',
        short_name: 'kAIzen',
        description: 'kAIzen technician app: incident alerts, live copilot and guided repairs.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#eef1f8',
        theme_color: '#eef1f8',
        icons: [
          { src: '/pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // App shell only; API, SSE and the Gemini Live WebSocket always go to the network.
        globPatterns: ['**/*.{js,css,html,png,svg,ico}'],
        globIgnores: ['mobile/**', 'models/**', 'presets/**', 'stitch/**', 'pwa-*.png'],
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/api\//, /^\/health/],
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && /^\/(models|mobile|presets)\//.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'kaizen-media', expiration: { maxEntries: 40 } },
          },
          {
            urlPattern: ({ url }) => url.origin === 'https://fonts.googleapis.com',
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'google-fonts-css' },
          },
          {
            urlPattern: ({ url }) => url.origin === 'https://fonts.gstatic.com',
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
  ],
  server: {
    port: 3001,
    strictPort: true,
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  preview: {
    port: 3001,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
  },
});
