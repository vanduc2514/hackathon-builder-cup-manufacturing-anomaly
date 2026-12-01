/// <reference types="vitest" />
// Vite configuration for the standalone mobile AR webapp: serves on :3004, proxies /api/ar to ar_sink.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const sinkTarget = process.env.AR_SINK_PROXY_TARGET ?? 'http://localhost:8020';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3004,
    strictPort: true,
    proxy: {
      '/api/ar': {
        target: sinkTarget,
        changeOrigin: true,
        ws: true,
      },
      '/health': {
        target: sinkTarget,
        changeOrigin: true,
      },
    },
  },
  preview: {
    port: 3004,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
  },
});
