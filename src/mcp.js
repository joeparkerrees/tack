#!/usr/bin/env node
// Tack MCP server: the agent's half. Talks to the local Tack server (starting it if needed).

import fs from 'node:fs'
import path from 'node:path'
import { McpServer } from '@modelcontextprotocol/server'
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import * as z from 'zod/v4'
import { formatNotes } from './format.js'
import { ensureServer } from './ensure.js'

async function call(method, route, body) {
  const base = await ensureServer()
  const url = `${base}/__tack${route}`
  const res = await fetch(url, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`)
  return data
}

// Turn whatever path the browser knew into a file in this project:
//   /Users/me/app/src/App.jsx → src/App.jsx        (absolute, inside the project)
//   /src/App.jsx              → web/src/App.jsx    (dev-server URL path, matched by suffix)
const cwd = process.cwd()
const SKIP = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.turbo', '.vercel', '.svelte-kit', 'coverage', '.cache'])
let fileList = null
let fileListAt = 0

function projectFiles() {
  if (fileList && Date.now() - fileListAt < 10_000) return fileList
  const out = []
  const walk = (dir, depth) => {
    if (depth > 8 || out.length > 20_000) return
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (e.name.startsWith('.') && e.name !== '.storybook') continue
      if (SKIP.has(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, depth + 1)
      else out.push(path.relative(cwd, full))
    }
  }
  walk(cwd, 0)
  fileList = out
  fileListAt = Date.now()
  return out
}

function toProjectPath(file) {
  if (file.startsWith(cwd + '/')) return file.slice(cwd.length + 1)
  if (fs.existsSync(path.join(cwd, file))) return file.replace(/^\.?\//, '')
  // Longest suffix match: try "/src/App.jsx", then "App.jsx".
  const parts = file.replace(/^\/+/, '').split('/')
  for (let i = 0; i < parts.length; i++) {
    const suffix = parts.slice(i).join('/')
    const hits = projectFiles().filter((f) => f === suffix || f.endsWith('/' + suffix))
    if (hits.length === 1) return hits[0]
    if (hits.length > 1) return `${hits[0]} (or ${hits.length - 1} other match${hits.length > 2 ? 'es' : ''})`
  }
  return null
}

function localize(notes) {
  for (const n of notes)
    for (const t of n.targets ?? []) {
      if (!t.src) continue
      const m = t.src.match(/^(.*?)(:\d+(?::\d+)?)?$/)
      const local = toProjectPath(m[1])
      if (local) t.src = local.replace(/ \(or/, `${m[2] ?? ''} (or`) + (local.includes(' (or') ? '' : m[2] ?? '')
      else t.src = `${t.src} (not found in ${cwd})`
    }
  return notes
}

const originParam = z.string().optional().describe('Only notes left on this page origin, e.g. http://localhost:3000')
const q = (params) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null))
  return s.size ? `?${s}` : ''
}

const text = (t) => ({ content: [{ type: 'text', text: t }] })
const fail = (e) => ({ content: [{ type: 'text', text: e.message }], isError: true })

const server = new McpServer({ name: 'tack', version: '0.1.0' })

const HOW = `Notes are pinned to real DOM elements; each target carries its source location (file:line:col of the JSX) and component. Live tweaks are values the user previewed in the browser that are not in code yet. Statuses: open (waiting on you), working, answered (waiting on the user), done.`

server.registerTool(
  'tack_wait',
  {
    description: `Wait until the user leaves or replies to a note, then return every open note as Markdown. Use this to run a review loop: wait → set each note to "working" → edit code → reply → wait again. Returns "No notes." on timeout; just call again. ${HOW}`,
    inputSchema: z.object({
      timeout_s: z.number().min(5).max(600).default(120).describe('Seconds to wait before returning empty'),
      origin: originParam,
    }),
  },
  async ({ timeout_s, origin }) => {
    try {
      const { notes } = await call('GET', `/wait${q({ timeout: timeout_s * 1000, origin })}`)
      return text(formatNotes(localize(notes)))
    } catch (e) {
      return fail(e)
    }
  },
)

server.registerTool(
  'tack_notes',
  {
    description: `List notes as Markdown without waiting. ${HOW}`,
    inputSchema: z.object({
      status: z.enum(['open', 'working', 'answered', 'done', 'all']).default('open'),
      origin: originParam,
    }),
  },
  async ({ status, origin }) => {
    try {
      const { notes } = await call('GET', `/notes${q({ status: status === 'all' ? undefined : status, origin })}`)
      return text(formatNotes(localize(notes)))
    } catch (e) {
      return fail(e)
    }
  },
)

server.registerTool(
  'tack_reply',
  {
    description:
      'Reply on a note; the reply appears pinned to the element in the browser. Set status "working" when you start on a note, "answered" when you need the user to look or decide, "done" when the change is in code (this clears its live tweaks and variants, since the code now carries them).',
    inputSchema: z.object({
      id: z.string().describe('Note id (or its number)'),
      text: z.string().default('').describe('Short reply. Say what changed, or ask one question.'),
      status: z.enum(['working', 'answered', 'done']).default('answered'),
      clear_variants: z.boolean().default(false),
    }),
  },
  async ({ id, text: t, status, clear_variants }) => {
    try {
      const { note } = await call('POST', '/reply', { id, text: t, status, clearVariants: clear_variants })
      return text(`#${note.n} is now ${note.status}.`)
    } catch (e) {
      return fail(e)
    }
  },
)

server.registerTool(
  'tack_variants',
  {
    description: `Offer options on a note for the user to flip between in the page, in place. They pick one and press Keep; it comes back through tack_wait with "chosen".
kind "css": each option is CSS for the note's first target, either declarations ("padding: 12px 20px; gap: 8px") or rules where & is the target ("& { gap: 8px } & > h2 { font-size: 20px }"). No code edit needed; previewed instantly.
kind "code": you have already wrapped the element in <Variants note="<id>" options={{ A: ..., B: ... }} /> from "tack/react"; pass the same option names. After a pick, replace the <Variants> with the winner.
Offer 3 to 6 options that differ meaningfully.`,
    inputSchema: z.object({
      id: z.string(),
      kind: z.enum(['css', 'code']).default('css'),
      options: z.array(z.object({ name: z.string().max(24), css: z.string().default('') })).min(2).max(9),
      text: z.string().default('').describe('Optional one-line framing shown above the options'),
    }),
  },
  async ({ id, kind, options, text: t }) => {
    try {
      const { note } = await call('POST', '/variants', { id, kind, options, text: t })
      return text(`#${note.n}: ${options.length} ${kind} variants offered. Wait for the pick with tack_wait.`)
    } catch (e) {
      return fail(e)
    }
  },
)

await server.connect(new StdioServerTransport())
