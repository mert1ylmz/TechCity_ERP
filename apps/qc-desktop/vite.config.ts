import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    port: 5179,
    strictPort: true,
    // Tarayıcıda geliştirme için: API adresi http://localhost:5179/api yapılırsa CORS'a takılmadan API'ye iletilir
    proxy: {
      '/api': 'http://localhost:3000',
    },
  },
});
