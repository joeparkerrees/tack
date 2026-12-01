// Where was this element written? Works at runtime, with no build plugin, in this order:
//   1. data-tack stamp (optional build plugin; exact)
//   2. React: fiber._debugSource (React ≤18 + Babel dev) or fiber._debugStack (React 19),
//      mapped back to the original file through the bundle's source map
//   3. Vue: component __file (dev builds)
//   4. Svelte: __svelte_meta.loc (dev builds)
// Returns { src: "path:line:col" | null, component: string | null, via }.

const cache = new WeakMap()

export function sourceOf(el) {
  if (cache.has(el)) return cache.get(el)
  const result = stampOf(el) ?? reactOf(el) ?? vueOf(el) ?? svelteOf(el) ?? Promise.resolve(empty())
  const p = Promise.resolve(result).catch(() => empty())
  cache.set(el, p)
  return p
}

const empty = () => ({ src: null, component: null, via: null })

// ---------- 1. stamp ----------
function stampOf(el) {
  const s = el.closest?.('[data-tack]')
  if (!s) return null
  return { src: s.getAttribute('data-tack'), component: s.getAttribute('data-tack-c'), via: 'stamp' }
}

// ---------- 2. React ----------
function fiberOf(el) {
  for (let node = el; node; node = node.parentElement) {
    for (const key in node) if (key.startsWith('__reactFiber$')) return node[key]
  }
  return null
}

function nameOf(type) {
  if (!type) return null
  if (typeof type === 'string') return null
  return type.displayName || type.name || type.render?.displayName || type.render?.name || type.type?.name || null
}

function reactOf(el) {
  let fiber = fiberOf(el)
  if (!fiber) return null
  // Nearest host fiber at or above, then its owner (the component whose JSX made it).
  while (fiber && typeof fiber.type !== 'string') fiber = fiber.return
  if (!fiber) return null
  let owner = fiber._debugOwner
  while (owner && !nameOf(owner.type)) owner = owner._debugOwner
  const component = nameOf(owner?.type)

  if (fiber._debugSource) {
    const { fileName, lineNumber, columnNumber } = fiber._debugSource
    return { src: `${fileName}:${lineNumber}:${columnNumber ?? 1}`, component, via: 'react' }
  }
  const stack = fiber._debugStack?.stack
  if (!stack) return { src: null, component, via: 'react' }
  const frame = firstUserFrame(stack)
  if (!frame) return { src: null, component, via: 'react' }
  return mapFrame(frame).then((pos) => ({ src: pos, component, via: 'react' }))
}

const FRAME = /\(?((?:https?|file|webpack-internal|rsc):\/\/[^\s)]+?):(\d+):(\d+)\)?\s*$/

function firstUserFrame(stack) {
  for (const line of stack.split('\n').slice(1)) {
    const m = line.match(FRAME)
    if (!m) continue
    const url = m[1]
    if (/node_modules|\/\.vite\/deps\/|react-dom|react_jsx|jsx-dev-runtime|\/_next\/static\/chunks\/(framework|main|webpack)/.test(url)) continue
    return { url, line: Number(m[2]), col: Number(m[3]) }
  }
  return null
}

async function mapFrame({ url, line, col }) {
  if (url.startsWith('webpack-internal:')) {
    // eval-source-map bundles: the path is in the URL; line numbers are already close to the original.
    const path = url.replace(/^webpack-internal:\/\/\/(\([^)]*\)\/)?/, '').replace(/^\.\//, '')
    return `${path}:${line}:${col}`
  }
  const map = await loadMap(url)
  const pos = map && lookup(map, line, col)
  if (pos) return `${pos.source}:${pos.line}:${pos.col}`
  return `${cleanUrl(url)}:${line}:${col}`
}

function cleanUrl(url) {
  try {
    const u = new URL(url)
    return u.origin === location.origin ? u.pathname : `${u.origin}${u.pathname}`
  } catch {
    return url
  }
}

// Is this element the outermost DOM node a component renders? Returns its name, or null.
// Used to draw components differently from plain elements, without labels.
export function componentRootName(el) {
  // React: walk up from the element's fiber; a component above with no DOM node in between.
  for (const key in el) {
    if (!key.startsWith('__reactFiber$')) continue
    for (let f = el[key].return; f; f = f.return) {
      if (typeof f.type === 'string') return null
      const name = nameOf(f.type)
      if (name) return name
    }
    return null
  }
  // Vue: the component's root element is this one.
  const inst = el.__vueParentComponent
  if (inst?.subTree?.el === el) return inst.type?.name ?? inst.type?.__name ?? 'Component'
  // Stamped builds: first stamped element inside a different owner.
  const own = el.getAttribute?.('data-tack-c')
  if (own && el.parentElement?.closest('[data-tack-c]')?.getAttribute('data-tack-c') !== own) return own
  return null
}

// ---------- 3. Vue ----------
function vueOf(el) {
  for (let node = el; node; node = node.parentElement) {
    const inst = node.__vueParentComponent
    if (inst) {
      const type = inst.type ?? {}
      const file = type.__file ?? null
      const component = type.name ?? type.__name ?? file?.split('/').pop()?.replace(/\.vue$/, '') ?? null
      return { src: file, component, via: 'vue' }
    }
  }
  return null
}

// ---------- 4. Svelte ----------
function svelteOf(el) {
  for (let node = el; node; node = node.parentElement) {
    const loc = node.__svelte_meta?.loc
    if (loc) {
      const component = loc.file?.split('/').pop()?.replace(/\.svelte$/, '') ?? null
      return { src: `${loc.file}:${loc.line}:${(loc.column ?? 0) + 1}`, component, via: 'svelte' }
    }
  }
  return null
}

// ---------- source maps ----------
const maps = new Map()

function loadMap(url) {
  const key = url.split('?')[0] + '?' + (url.split('?')[1] ?? '')
  if (!maps.has(key)) maps.set(key, fetchMap(url).catch(() => null))
  return maps.get(key)
}

async function fetchMap(url) {
  const code = await (await fetch(url)).text()
  const m = code.match(/\/\/[#@] sourceMappingURL=(\S+)\s*$/m) ?? [...code.matchAll(/\/\/[#@] sourceMappingURL=(\S+)/g)].at(-1)
  if (!m) return null
  const ref = m[1]
  let json
  if (ref.startsWith('data:')) {
    const b64 = ref.slice(ref.indexOf(',') + 1)
    json = JSON.parse(decodeURIComponent(escape(atob(b64))))
  } else {
    json = await (await fetch(new URL(ref, url))).json()
  }
  if (json.sections) return null // indexed maps: rare in dev; skip
  return { json, lines: decodeMappings(json.mappings), base: new URL(ref.startsWith('data:') ? url : new URL(ref, url)) }
}

function lookup(map, line, col) {
  const segs = map.lines[line - 1]
  if (!segs?.length) return null
  let best = null
  for (const s of segs) {
    if (s[0] <= col - 1 && s.length >= 4) best = s
    else if (s[0] > col - 1) break
  }
  best ??= segs.find((s) => s.length >= 4)
  if (!best) return null
  const { sources, sourceRoot } = map.json
  return { source: normalizeSource(sources[best[1]], sourceRoot, map.base), line: best[2] + 1, col: best[3] + 1 }
}

// Turn a source map entry into the most useful path: absolute on disk if known, else the
// path the dev server serves it at (which the agent matches against the project).
function normalizeSource(src, root = '', base) {
  let s = (root ? root.replace(/\/?$/, '/') : '') + src
  if (/^webpack:\/\//.test(s)) return s.replace(/^webpack:\/\/[^/]*\//, '').replace(/^\.\//, '')
  if (/^turbopack:\/\//.test(s)) return s.replace(/^turbopack:\/\/\/(\[project\]\/)?/, '')
  if (s.startsWith('/') && !s.startsWith('//')) return s // absolute path on disk
  try {
    const u = new URL(s, base) // relative entries resolve against the map's location
    if (u.protocol === 'file:') return decodeURIComponent(u.pathname)
    if (u.origin === location.origin) return decodeURIComponent(u.pathname).replace(/^\/@fs(?=\/)/, '')
    return u.href
  } catch {}
  return s
}

const B64 = Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((c, i) => [c, i]))

// Standard source map VLQ decoding into [genCol, srcIdx, srcLine, srcCol] per generated line.
function decodeMappings(mappings) {
  const lines = []
  let srcIdx = 0, srcLine = 0, srcCol = 0
  for (const lineStr of mappings.split(';')) {
    const segs = []
    let genCol = 0
    if (lineStr) {
      for (const segStr of lineStr.split(',')) {
        const v = vlq(segStr)
        if (!v.length) continue
        genCol += v[0]
        if (v.length >= 4) {
          srcIdx += v[1]
          srcLine += v[2]
          srcCol += v[3]
          segs.push([genCol, srcIdx, srcLine, srcCol])
        } else segs.push([genCol])
      }
    }
    lines.push(segs)
  }
  return lines
}

function vlq(str) {
  const out = []
  let shift = 0, value = 0
  for (const ch of str) {
    const d = B64[ch]
    value += (d & 31) << shift
    if (d & 32) shift += 5
    else {
      out.push(value & 1 ? -(value >>> 1) : value >>> 1)
      shift = value = 0
    }
  }
  return out
}
