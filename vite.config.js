import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'es2020',
    sourcemap: false,
    cssCodeSplit: false,
    rollupOptions: {
      input: { main: 'index.html', privacy: 'privacy.html', terms: 'terms.html', rules: 'rules.html' },
    },
    minify: 'esbuild',
  },
  server: { port: 5173 },
});