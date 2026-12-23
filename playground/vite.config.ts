import { defineConfig } from 'vite-plus'

export default defineConfig({
  base: './',
  worker: { format: 'es' },
  build: { outDir: '../dist-pages/playground', emptyOutDir: true, target: 'es2023' },
})
