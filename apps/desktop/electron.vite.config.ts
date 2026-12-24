import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { prepareFonts } from './build-tools/fonts'

export default defineConfig({
  main: {
    build: {
      externalizeDeps: { exclude: ['@chatsupi/core', '@chatsupi/modules'] },
      rollupOptions: { input: { index: resolve('src/main/index.ts'), 'tokenizer-worker': resolve('src/main/tokenizer-worker.ts') } },
    },
  },
  preload: {
    build: {
      externalizeDeps: { exclude: ['@chatsupi/core'] },
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } },
    },
  },
  renderer: {
    build: { rollupOptions: { input: { index: resolve('src/renderer/index.html'), 'status-preview': resolve('src/renderer/status-preview.html') } } },
    resolve: { alias: { '@': resolve('src/renderer/src') } },
    plugins: [
      { name: 'chatsupi-bundled-fonts', configResolved: (config) => prepareFonts(config.publicDir) },
      react(), tailwindcss(),
    ],
  },
})
