import { defineConfig } from 'vite-plus'

export default defineConfig({
  base: './',
  build: {
    outDir: '../dist-pages/playground',
    emptyOutDir: true,
    target: 'es2023',
    assetsInlineLimit: 0,
  },
})
