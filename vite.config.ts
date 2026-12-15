import { defineConfig } from 'vite';

// base './' so the built site runs from any folder on any plain web server.
export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
});
