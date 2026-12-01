#!/usr/bin/env node
// Tack server: one small local process for every project and framework.
//   GET  /tack.js           the panel (plus /format.js, /source.js it imports)
//   WS   /ws                 the panel's live connection
//   GET  /__tack/...         the agent's API (used by the MCP server)
// Notes live in ~/.tack/notes.json, tagged with the page origin they were left on.
// Start: `npx tack` (or the MCP server and the Vite plugin start it for you).

import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

export const DEFAULT_PORT = Number(process.env.TACK_PORT ?? 7357)
const here = path.dirname(fileURLToPath(import.meta.url))
const DIR = process.env.TACK_HOME ?? path.join(os.homedir(), '.tack')
const BATCH_QUIET_MS = 1200
const ASSETS = { '/tack.js': 'client.js', '/format.js': 'format.js', '/source.js': 'source.js' }

export function startServer({ port = DEFAULT_PORT, host = '127.0.0.1' } = {}) {
  const store = createStore(path.join(DIR, 'notes.json'))
  // Viewer preferences, shared by every site (a page's own storage is per-origin).
  const settingsFile = path.join(DIR, 'settings.json')
  let settings = {}
  try {
    settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  } catch {}
  const sockets = new Set()

  const server = http.createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*')
    res.setHeader('access-control-allow-headers', 'content-type')
    res.setHeader('access-control-allow-private-network', 'true')
    if (req.method === 'OPTIONS') return res.end()
    const url = new URL(req.url, 'http://x')

    if (ASSETS[url.pathname]) {
      res.setHeader('content-type', 'text/javascript; charset=utf-8')
      res.setHeader('cache-control', 'no-store')
      return res.end(fs.readFileSync(path.join(here, ASSETS[url.pathname]), 'utf8'))
    }
    if (url.pathname.startsWith('/__tack/')) {
      return api(req, res, url, store).catch((err) => send(res, 500, { error: String(err) }))
    }
    send(res, 404, { error: 'Not found' })
  })

  const wss = new WebSocketServer({ server, path: '/ws' })
  wss.on('error', () => {}) // the http server reports listen errors
  wss.on('connection', (ws) => {
    ws.origin = null
    sockets.add(ws)
    ws.on('close', () => sockets.delete(ws))
    ws.on('message', (raw) => {
      let msg
      try {
        msg = JSON.parse(raw)
      } catch {
        return
      }
      const { type, data = {} } = msg
      if (type === 'hello') {
        ws.origin = data.origin
        return push(ws)
      }
      if (type === 'upsert') store.upsert({ ...data, origin: ws.origin })
      if (type === 'delete') store.remove(data.id)
      if (type === 'say') store.say(data.id, 'you', data.text)
      if (type === 'choose') store.choose(data.id, data.name)
      if (type === 'settings') {
        settings = { ...settings, ...data }
        fs.mkdirSync(DIR, { recursive: true })
        fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2))
        sockets.forEach(push)
      }
      if (type === 'resolve') store.reply(data.id, '', 'done') // resolved by you, Figma-style
    })
  })

  const push = (ws) => {
    if (ws.readyState !== 1) return
    ws.send(JSON.stringify({ type: 'state', data: { notes: store.notes.filter((n) => n.origin === ws.origin), settings } }))
  }
  store.onChange(() => sockets.forEach(push))

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve({ server, port, url: `http://${host}:${port}` }))
  })
}

async function api(req, res, url, store) {
  const route = `${req.method} ${url.pathname.slice('/__tack'.length)}`
  const origin = url.searchParams.get('origin')
  const scoped = (list) => (origin ? list.filter((n) => n.origin === origin) : list)

  if (route === 'GET /health') return send(res, 200, { ok: true, pid: process.pid, version: 2 })

  if (route === 'GET /notes') {
    const status = url.searchParams.get('status')
    const notes = scoped(status ? store.notes.filter((n) => n.status === status) : store.notes)
    store.markSeen(notes)
    return send(res, 200, { notes })
  }

  if (route === 'GET /wait') {
    const timeout = Math.min(Number(url.searchParams.get('timeout') ?? 60000), 10 * 60000)
    const notes = await store.waitForOpen(timeout, origin)
    store.markSeen(notes)
    return send(res, 200, { notes })
  }

  const body = req.method === 'POST' ? await readJson(req) : {}

  if (route === 'POST /reply') {
    const note = store.reply(body.id, body.text, body.status, { clearVariants: body.clearVariants })
    return note ? send(res, 200, { note }) : send(res, 404, { error: `No note ${body.id}. Known: ${store.ids()}` })
  }

  if (route === 'POST /variants') {
    const note = store.setVariants(body.id, body.kind ?? 'css', body.options, body.text)
    return note ? send(res, 200, { note }) : send(res, 404, { error: `No note ${body.id}. Known: ${store.ids()}` })
  }

  send(res, 404, { error: `Unknown route ${route}` })
}

function createStore(file) {
  let notes = []
  try {
    notes = JSON.parse(fs.readFileSync(file, 'utf8')).notes ?? []
  } catch {}

  const listeners = new Set()
  const waiters = new Set()
  let quietTimer = null

  // Numbers are per page origin, contiguous, in creation order.
  const renumber = () => {
    notes.sort((a, b) => a.createdAt - b.createdAt)
    const counters = new Map()
    for (const n of notes) {
      const c = (counters.get(n.origin) ?? 0) + 1
      counters.set(n.origin, c)
      n.n = c
    }
  }

  const commit = ({ quiet = false } = {}) => {
    renumber()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ notes }, null, 2))
    for (const fn of listeners) fn()
    if (quiet) return
    // Let a burst of notes settle before handing them to a waiting agent.
    clearTimeout(quietTimer)
    quietTimer = setTimeout(flushWaiters, BATCH_QUIET_MS)
  }

  const open = (origin) => notes.filter((n) => n.status === 'open' && (!origin || n.origin === origin))

  const flushWaiters = () => {
    for (const w of [...waiters]) {
      const pending = open(w.origin)
      if (pending.length) w.done(pending)
    }
  }

  const find = (id) => notes.find((n) => n.id === id) ?? notes.filter((n) => String(n.n) === String(id)).at(-1)
  const now = () => Date.now()

  return {
    get notes() {
      return notes
    },
    ids: () => notes.map((n) => `${n.id} (#${n.n} on ${n.origin})`).join(', ') || 'none',
    onChange: (fn) => listeners.add(fn),

    // The agent has fetched these: the panel shows "Seen" until it starts work or replies.
    markSeen(list) {
      let changed = false
      for (const n of list) {
        if (n.status !== 'open') continue
        const lastYou = n.thread.filter((m) => m.from === 'you').at(-1)?.at ?? n.createdAt
        if (!n.seenAt || n.seenAt < lastYou) (n.seenAt = now()), (changed = true)
      }
      if (changed) commit({ quiet: true })
    },

    upsert(incoming) {
      const existing = notes.find((n) => n.id === incoming.id)
      if (existing) {
        for (const k of ['targets', 'tweaks', 'anchor', 'page']) if (incoming[k] !== undefined) existing[k] = incoming[k]
        existing.updatedAt = now()
        if (existing.status === 'done' || existing.status === 'answered') existing.status = 'open'
      } else {
        notes.push({
          id: incoming.id,
          n: 0,
          status: 'open',
          origin: incoming.origin,
          page: incoming.page,
          createdAt: now(),
          updatedAt: now(),
          targets: incoming.targets ?? [],
          anchor: incoming.anchor,
          tweaks: incoming.tweaks ?? [],
          thread: incoming.text ? [{ from: 'you', text: incoming.text, at: now() }] : [],
          variants: null,
        })
      }
      commit()
    },

    remove(id) {
      notes = notes.filter((n) => n.id !== id)
      commit()
    },

    say(id, from, text) {
      const note = find(id)
      if (!note || !text?.trim()) return
      note.thread.push({ from, text: text.trim(), at: now() })
      note.status = 'open'
      note.updatedAt = now()
      commit()
    },

    choose(id, name) {
      const note = find(id)
      if (!note?.variants) return
      note.variants.chosen = name
      note.thread.push({ from: 'you', text: `Keep ${name}.`, at: now() })
      note.status = 'open'
      note.updatedAt = now()
      commit()
    },

    reply(id, text, status = 'answered', { clearVariants } = {}) {
      const note = find(id)
      if (!note) return null
      if (text?.trim()) note.thread.push({ from: 'agent', text: text.trim(), at: now() })
      note.status = status
      if (status === 'done') note.tweaks = []
      if (clearVariants || status === 'done') note.variants = null
      note.updatedAt = now()
      commit()
      return note
    },

    setVariants(id, kind, options, text) {
      const note = find(id)
      if (!note || !Array.isArray(options) || !options.length) return null
      note.variants = { kind, options, chosen: null }
      if (text?.trim()) note.thread.push({ from: 'agent', text: text.trim(), at: now() })
      note.status = 'answered'
      note.updatedAt = now()
      commit()
      return note
    },

    waitForOpen(timeout, origin) {
      const pending = open(origin)
      if (pending.length) return Promise.resolve(pending)
      return new Promise((resolve) => {
        const w = {
          origin,
          done(value) {
            clearTimeout(timer)
            waiters.delete(w)
            resolve(value)
          },
        }
        const timer = setTimeout(() => w.done([]), timeout)
        waiters.add(w)
      })
    },
  }
}

function send(res, status, body) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify(body))
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (c) => (data += c))
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {})
      } catch (e) {
        reject(e)
      }
    })
  })
}

// Run directly: `node server.js` / `npx tack`
if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  startServer()
    .then(({ url }) => {
      console.log(`Tack on ${url}`)
      console.log(`Add to any page:  <script type="module" src="${url}/tack.js"></script>`)
      console.log(`Or paste in the browser console:  import('${url}/tack.js')`)
    })
    .catch((err) => {
      if (err.code === 'EADDRINUSE') console.log(`Tack is already running on port ${DEFAULT_PORT}.`)
      else throw err
    })
}
