import path from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// The `@/*` alias matches Phoson-Desktop so ported shadcn components resolve `@/lib/utils`.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { '@': path.resolve(import.meta.dirname, './src') },
  },
  build: {
    // Only on-demand chunks pass 500 kB: Mermaid's layout engine and Shiki's largest
    // grammars, loaded when a reply needs them. The initial bundle stays far below.
    chunkSizeWarningLimit: 1600,
    rolldownOptions: {
      output: {
        // Libraries change far less often than the app: separate chunks stay cached across deploys.
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler|react-router)[\\/]/, priority: 20 },
            // Listed explicitly: a catch-all node_modules group would also swallow the
            // on-demand chunks (Markdown, KaTeX, Shiki, Mermaid) into the initial load.
            {
              name: 'ui',
              test: /node_modules[\\/](@radix-ui|@floating-ui|lucide-react|tailwind-merge|class-variance-authority|clsx|next-themes|react-remove-scroll[^\\/]*|react-style-singleton|use-callback-ref|use-sidecar|aria-hidden|get-nonce|tslib)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      '/api': { target: 'http://localhost:8080', changeOrigin: true },
    },
  },
})
