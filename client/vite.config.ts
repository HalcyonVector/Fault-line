import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Relative, so the build works under a project path such as /Fault-line/ as well as at a site root.
  base: './',
  plugins: [react()],
  build: {
    // Most of the bundle is bundled geodata (country outlines, plate boundaries, cities), not code.
    chunkSizeWarningLimit: 700,
  },
  server: {
    port: 5274,
    strictPort: true,
  },
});
