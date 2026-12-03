import { defineConfig, type Plugin } from 'vite'
import path from 'node:path'
import electron from 'vite-plugin-electron/simple'
import react from '@vitejs/plugin-react'
import pkg from './package.json'

/**
 * What the app window may load, in the built app only (the dev server needs
 * inline scripts for hot reload). Scripts only from the app itself, so even an
 * injected piece of HTML can't run code; audio from the app's own loopback
 * player; network only to that player and GitHub's release check.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob: http://127.0.0.1:*",
  "connect-src 'self' http://127.0.0.1:* dawpreview: https://api.github.com",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join('; ')

const contentSecurityPolicy = (): Plugin => ({
  name: 'dawlab-content-security-policy',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY }, injectTo: 'head-prepend' },
  ],
})

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      contentSecurityPolicy(),
      electron({
        main: {
          entry: 'electron/main.ts',
          vite: {
            build: {
              rollupOptions: {
                // Add the worker as an additional entry point
                input: {
                  main: path.join(__dirname, 'electron/main.ts'),
                  metadataExtractor: path.join(__dirname, 'electron/workers/metadataExtractor.ts'),
                },
                output: {
                  entryFileNames: '[name].js',
                }
              }
            }
          }
        },
        preload: {
          input: path.join(__dirname, 'electron/preload.ts'),
        },
        renderer: process.env.NODE_ENV === 'test'
          ? undefined
          : {},
      }),
    ],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
        'tty': path.resolve(__dirname, 'src/utils/tty-shim.ts'),
      },
    },
    define: {
      // Only define what's absolutely necessary
      'global': 'globalThis',
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(pkg.version),
    },
    optimizeDeps: {
      esbuildOptions: {
        define: {
          global: 'globalThis'
        }
      }
    }
  }
})
