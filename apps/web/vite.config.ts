import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // The API also serves the embeddable widget script and SEO files at the site root.
    proxy: {
      '/api': { target: 'http://localhost:4000', changeOrigin: false },
      '/widget.js': { target: 'http://localhost:4000', changeOrigin: false },
      '/robots.txt': { target: 'http://localhost:4000', changeOrigin: false },
      '/sitemap.xml': { target: 'http://localhost:4000', changeOrigin: false },
    },
  },
  preview: { port: 5173, proxy: { '/api': 'http://localhost:4000', '/widget.js': 'http://localhost:4000', '/robots.txt': 'http://localhost:4000', '/sitemap.xml': 'http://localhost:4000' } },
  build: {
    chunkSizeWarningLimit: 1200,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          charts: ['recharts'],
          query: ['@tanstack/react-query'],
          flow: ['@xyflow/react'],
        },
      },
    },
  },
});
