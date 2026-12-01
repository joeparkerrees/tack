// Optional Vite plugin. Tack works without it (see README); with it you get:
//  - the panel injected automatically in dev
//  - exact source stamps on every JSX element (more precise than runtime lookup, and works
//    for frameworks without dev source info)
//  - the Tack server started for you

import path from 'node:path'
import { ensureServer, TACK_URL } from './ensure.js'
import { stamp } from './stamp.js'

export default function tack({ stamp: doStamp = true } = {}) {
  return {
    name: 'tack',
    apply: 'serve',
    enforce: 'pre',

    configureServer() {
      ensureServer().catch((err) => console.warn(`[tack] ${err.message}`))
    },

    transform(code, id) {
      if (!doStamp || id.includes('/node_modules/') || id.startsWith('\0')) return null
      const file = id.split('?')[0]
      if (!/\.[jt]sx$/.test(file)) return null
      // Relative to where the dev server was started (usually the project root, where the agent runs).
      return stamp(code, path.relative(process.cwd(), file))
    },

    transformIndexHtml() {
      return [{ tag: 'script', attrs: { type: 'module', src: `${TACK_URL}/tack.js` }, injectTo: 'body' }]
    },
  }
}
