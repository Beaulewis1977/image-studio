// Adapted from Claude Session Dashboard (MIT, Copyright (c) 2026 Beau Lewis).
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const shared = resolve(import.meta.dirname, 'src/shared')
const tools = resolve(import.meta.dirname, 'tools')

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared, '@tools': tools } },
    build: {
      // Dependencies are bundled into out/main, so the app ships no node_modules.
      externalizeDeps: false,
      rollupOptions: {
        // ws (the phone companion's live updates) tries these optional native
        // add-ons and works without them: they're never installed (rule 5).
        external: ['bufferutil', 'utf-8-validate']
      }
    }
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    build: {
      externalizeDeps: true,
      rollupOptions: {
        // The window's bridge, the hidden thumbnail worker's (Phase 4) and
        // the hidden SVG window's (Phase 7b).
        input: {
          index: resolve(import.meta.dirname, 'src/preload/index.ts'),
          thumbs: resolve(import.meta.dirname, 'src/preload/thumbs.ts'),
          'svg-render': resolve(import.meta.dirname, 'src/preload/svg-render.ts')
        },
        // Sandboxed preload scripts must be CommonJS.
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src/renderer'),
    resolve: {
      alias: {
        '@': resolve(import.meta.dirname, 'src/renderer/src'),
        '@shared': shared
      }
    },
    plugins: [react(), tailwindcss()],
    build: {
      // No <link rel="modulepreload"> tags: the window loads from disk (nothing
      // to gain), and the links would put this PC's install path in the page.
      modulePreload: false,
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/renderer/index.html'),
          // The phone companion's web app (served by the main process, src/main/phone).
          mobile: resolve(import.meta.dirname, 'src/renderer/mobile.html')
        }
      }
    }
  }
})
