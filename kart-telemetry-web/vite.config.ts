import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  // Avoid a dev-server reload on the first lazy export after calibration.
  optimizeDeps: { include: ['mediabunny'] },
  plugins: [react(), tailwindcss()],
});
