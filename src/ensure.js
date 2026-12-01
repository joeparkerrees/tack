// Make sure a Tack server is running; start one in the background if not.

import { spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const TACK_URL = (process.env.TACK_URL ?? `http://127.0.0.1:${process.env.TACK_PORT ?? 7357}`).replace(/\/$/, '')

export async function healthy() {
  try {
    const res = await fetch(`${TACK_URL}/__tack/health`, { signal: AbortSignal.timeout(800) })
    return res.ok
  } catch {
    return false
  }
}

export async function ensureServer() {
  if (await healthy()) return TACK_URL
  const child = spawn(process.execPath, [path.join(here, 'server.js')], { detached: true, stdio: 'ignore' })
  child.unref()
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100))
    if (await healthy()) return TACK_URL
  }
  throw new Error(`Couldn't start the Tack server on ${TACK_URL}. Run \`node ${path.join(here, 'server.js')}\` to see why.`)
}
