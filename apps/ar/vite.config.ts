/// <reference types="vitest" />
// Vite configuration for the standalone WebXR AR webapp (dev server on :3004).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 3004,
    strictPort: true,
    host: true,
  },
  preview: {
    port: 3004,
    strictPort: true,
  },
  test: {
    environment: 'jsdom',
  },
});
