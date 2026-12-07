import { readFileSync } from 'fs'
import { resolve } from 'path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * The renderer as a static site for the Android app (Capacitor serves it from
 * https://localhost). Build with `--mode android`: the browser runtime checks the mode to
 * run its gateway in the page instead of calling the Vite development server.
 */

/** Hosts the page calls directly: NovelAI, and the Hugging Face Spaces for background removal */
const CONNECT_SOURCES = [
  "'self'",
  'data:',
  'blob:',
  'https://image.novelai.net',
  'https://huggingface.co',
  'https://*.huggingface.co',
  'https://*.hf.space',
  'wss://*.hf.space'
]

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  `connect-src ${CONNECT_SOURCES.join(' ')}`,
  "worker-src 'self'"
].join('; ')

function androidPage(): Plugin {
  return {
    name: 'nais-android-page',
    transformIndexHtml(html) {
      const next = html.replace(
        /(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/,
        `$1${CONTENT_SECURITY_POLICY}$2`
      )
      if (next === html)
        throw new Error('index.html has no Content-Security-Policy meta to replace')
      // Lay out at the screen's width (phones get the compact layout, lib/platform.ts) and draw
      // behind the system bars; App pads the root by the safe area
      return next.replace(
        '<title>',
        '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />\n    <title>'
      )
    }
  }
}

/** The tag list and tokenizers the in-page gateway loads (src/renderer/src/browser/android) */
const RESOURCES = [
  'tags.json',
  't5_tokenizer.json',
  'qwen35/tokenizer.json.gz',
  'qwen35/tokenizer_config.json.gz',
  'qwen35/LICENSE',
  'qwen35/NOTICE.md'
]

function androidResources(): Plugin {
  return {
    name: 'nais-android-resources',
    apply: 'build',
    generateBundle() {
      for (const name of RESOURCES) {
        this.emitFile({
          type: 'asset',
          fileName: `nais-resources/${name}`,
          source: readFileSync(resolve('resources', name))
        })
      }
    }
  }
}

/** The version the APK carries, beta included: scripts/prepare-android.mjs sets it from the same file */
const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8')) as { version: string }

export default defineConfig({
  root: resolve('src/renderer'),
  define: {
    __NAIS_ANDROID_VERSION__: JSON.stringify(`${version} (Android Beta)`)
  },
  base: './',
  resolve: {
    alias: {
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  },
  plugins: [androidPage(), androidResources(), react(), tailwindcss()],
  worker: {
    format: 'es'
  },
  build: {
    outDir: resolve('out/android-web'),
    emptyOutDir: true
  }
})
