// Tack panel. Served by the Tack server; loads into any page, any framework:
//   <script type="module" src="http://127.0.0.1:7357/tack.js"></script>   or   import('http://127.0.0.1:7357/tack.js')
// ⇧T pick · click an element · drag a lasso (⌥ = innermost) · Esc to leave.

import { formatNotes } from './format.js'
import { componentRootName, sourceOf } from './source.js'

const SERVER = new URL('.', import.meta.url)

if (!window.__tackMounted) {
  window.__tackMounted = true
  queueMicrotask(mount) // after the constants below are initialised
}

// Live connection to the Tack server, reconnecting quietly if it restarts.
function connect(onState) {
  let ws = null
  let queue = []
  const open = () => {
    const url = new URL('ws', SERVER)
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
    ws = new WebSocket(url)
    ws.onopen = () => {
      ws.send(JSON.stringify({ type: 'hello', data: { origin: location.origin } }))
      for (const m of queue) ws.send(m)
      queue = []
    }
    ws.onmessage = (e) => {
      const msg = JSON.parse(e.data)
      if (msg.type === 'state') onState(msg.data)
    }
    ws.onclose = () => setTimeout(open, 1000)
  }
  open()
  return (type, data) => {
    const m = JSON.stringify({ type, data })
    if (ws?.readyState === 1) ws.send(m)
    else queue.push(m)
  }
}

function mount() {
  // ---------- state ----------
  let notes = []
  let picking = false
  let hoverEl = null
  let draft = null // { id, targets: Element[], anchor, tweaks: [] }
  let openId = null // note id whose popover is open
  let showTweaks = false
  let lasso = null // { points: [[x,y]], inner: bool, picks: Element[] }
  const localVariant = new Map() // note id → active variant name
  const composeText = new Map() // note/draft id → unsent text
  let showResolved = false
  let settings = {} // { details: true | false } once chosen; shared across sites via the server
  const readAt = load('tack:read', {}) // note id → when you last opened it (for unread dots)
  const appliedTweaks = new Map() // element → Map(prop → original inline value)

  const registry = (window.__tack ??= createRegistry())

  // ---------- DOM ----------
  const host = document.createElement('div')
  host.id = 'tack-root'
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646'
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = `<style>${STYLES}</style>
    <div class="layer">
      <div class="ancestors"></div>
      <div class="hover" hidden></div>
      <div class="selection"></div>
      <svg class="lasso" width="100%" height="100%"><path /></svg>
      <div class="markers"></div>
      <div class="pop" hidden></div>
    </div>
    <div class="dock">
      <button class="pick" title="Comment (C)">${ICON.pick}</button>
      <span class="count" hidden></span>
      <button class="resolved" title="Show resolved">${ICON.check}</button>
      <button class="details" title="Code details">${ICON.code}</button>
      <button class="copy" title="Copy notes as Markdown (⇧C)">${ICON.copy}</button>
    </div>
    <div class="welcome" hidden>
      <b>Show code details?</b>
      <div><button data-details="false">On hover</button><button data-details="true">Always</button></div>
    </div>
    <style id="variant-css"></style>`
  document.documentElement.appendChild(host)

  const $ = (sel) => root.querySelector(sel)
  const hoverBox = $('.hover')
  const ancestorsLayer = $('.ancestors')
  const selectionLayer = $('.selection')
  const lassoSvg = $('.lasso')
  const lassoPath = $('.lasso path')
  const markers = $('.markers')
  const pop = $('.pop')
  const dock = $('.dock')
  const pickBtn = $('.pick')
  const countEl = $('.count')
  const resolvedBtn = $('.resolved')
  const detailsBtn = $('.details')
  const welcome = $('.welcome')
  const peek = document.createElement('div')
  peek.className = 'peek'
  peek.hidden = true
  root.querySelector('.layer').appendChild(peek)
  // Variant CSS has to live in the page, not the shadow root, to reach page elements.
  const variantStyle = document.createElement('style')
  variantStyle.id = 'tack-variants'
  document.head.appendChild(variantStyle)

  // ---------- server ----------
  const send = connect((data) => {
    notes = data.notes
    settings = data.settings ?? {}
    render()
  })

  // ---------- element info ----------
  const page = () => location.pathname

  function isOurs(el) {
    return el === host || host.contains(el)
  }

  function pageElementAt(x, y) {
    for (const el of document.elementsFromPoint(x, y)) {
      if (isOurs(el)) continue
      if (el === document.documentElement || el === document.body) return null
      return el
    }
    return null
  }

  // Synchronous snapshot; source comes from describe() below.
  function snapshot(el, source = {}) {
    const cs = getComputedStyle(el)
    const r = el.getBoundingClientRect()
    return {
      tag: el.tagName.toLowerCase(),
      src: source.src ?? null,
      component: source.component ?? null,
      text: (el.innerText || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60),
      selector: selectorFor(el),
      rect: { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height },
      styles: {
        display: cs.display,
        gap: cs.gap,
        padding: cs.padding,
        margin: cs.margin,
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight,
        letterSpacing: cs.letterSpacing,
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        borderRadius: cs.borderRadius,
        border: cs.border,
        boxShadow: cs.boxShadow,
        opacity: cs.opacity,
      },
    }
  }

  async function describe(el) {
    return snapshot(el, await sourceOf(el))
  }

  function selectorFor(el) {
    if (el.id) return `#${CSS.escape(el.id)}`
    const parts = []
    let node = el
    while (node && node !== document.body && parts.length < 6) {
      let part = node.tagName.toLowerCase()
      if (node.id) {
        parts.unshift(`#${CSS.escape(node.id)}`)
        break
      }
      const parent = node.parentElement
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === node.tagName)
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`
      }
      parts.unshift(part)
      node = parent
    }
    return parts.join(' > ')
  }

  // Find a note's element again after reloads and re-renders.
  const resolved = new WeakMap() // target object → element
  function resolve(target) {
    const cached = resolved.get(target)
    if (cached?.isConnected) return cached
    const el = find(target)
    if (el) resolved.set(target, el)
    return el
  }

  function find(target) {
    const textOf = (c) => (c.innerText || c.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60)
    const textOk = (c) => !target.text || textOf(c) === target.text
    let el = null
    try {
      el = document.querySelector(target.selector)
    } catch {}
    if (el && el.tagName.toLowerCase() === target.tag && textOk(el)) return el
    // The page moved on. Look among likely matches and take the one nearest where it was.
    let pool = target.src ? [...document.querySelectorAll(`[data-tack="${CSS.escape(target.src)}"]`)] : []
    if (!pool.length) pool = [...document.getElementsByTagName(target.tag)].filter(textOk)
    let best = null
    let bestD = Infinity
    for (const c of pool) {
      if (isOurs(c)) continue
      const r = c.getBoundingClientRect()
      const d = Math.hypot(r.x + scrollX - target.rect.x, r.y + scrollY - target.rect.y)
      if (d < bestD) (bestD = d), (best = c)
    }
    return best ?? el
  }

  // ---------- picking ----------
  // Default: a smart picker. Hover shows the element you most likely mean; click picks it;
  // click the selection again to widen to the next level up. Hold ⌥ for the pencil (lasso).
  // No labels: components are purple, elements blue, plain wrapper frames dashed grey.

  const INTERACTIVE = new Set(['A', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'LABEL', 'IMG', 'SVG', 'VIDEO', 'CANVAS', 'PICTURE', 'IFRAME', 'SUMMARY'])
  const TEXTY = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'FIGCAPTION', 'TD', 'TH', 'DT', 'DD', 'PRE'])
  const PENCIL = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="M3 21l1.5-5.5L16 4a2.1 2.1 0 0 1 3 3L7.5 18.5z" fill="white" stroke="black" stroke-width="1.5" stroke-linejoin="round"/></svg>')}") 3 21, crosshair`

  function hasBox(el) {
    const cs = getComputedStyle(el)
    if (cs.backgroundImage !== 'none') return true
    if (!/rgba\(.*,\s*0\)$|transparent/.test(cs.backgroundColor)) return true
    if (cs.boxShadow !== 'none') return true
    return ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none')
  }

  function kindOf(el) {
    if (componentRootName(el)) return 'component'
    const tag = el.tagName.toUpperCase()
    if (INTERACTIVE.has(tag) || TEXTY.has(tag) || hasBox(el)) return 'element'
    return 'frame'
  }

  const up = (el) => (el.parentElement && el.parentElement !== document.body && el.parentElement !== document.documentElement ? el.parentElement : null)

  // The element you most likely mean under the pointer.
  function smartTarget(leaf) {
    let el = leaf instanceof SVGElement && !(leaf instanceof SVGSVGElement) ? leaf.ownerSVGElement ?? leaf : leaf
    // Inside a button or link, mean the button or link.
    const control = el.closest('a, button, label, summary, [role="button"]')
    if (control && !isOurs(control)) return control
    for (let node = el; node; node = up(node)) if (kindOf(node) !== 'frame') return node
    return el
  }

  // One meaningful level up: skip wrappers that share the same box.
  function widen(el) {
    const r = el.getBoundingClientRect()
    for (let node = up(el); node; node = up(node)) {
      const q = node.getBoundingClientRect()
      const same = Math.abs(q.width - r.width) < 2 && Math.abs(q.height - r.height) < 2
      if (!same) return node
    }
    return el
  }

  function setPicking(on) {
    picking = on
    if (on && settings.details === undefined) welcome.hidden = false
    pickBtn.classList.toggle('on', on)
    cursor()
    if (!on) {
      hoverEl = null
      hoverBox.hidden = true
      ancestorsLayer.innerHTML = ''
    }
  }

  let altDown = false
  function cursor() {
    document.documentElement.style.cursor = picking ? (altDown ? PENCIL : 'default') : ''
  }

  function boxStyle(node, r) {
    Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` })
  }

  function showHover(el) {
    hoverEl = el
    ancestorsLayer.innerHTML = ''
    if (!el) return (hoverBox.hidden = true)
    boxStyle(hoverBox, el.getBoundingClientRect())
    hoverBox.className = `hover ${kindOf(el)}`
    hoverBox.hidden = false
    // Show nesting: the next few containers, by kind, faintly.
    let node = el
    let last = el.getBoundingClientRect()
    for (let i = 0; i < 3; ) {
      node = up(node)
      if (!node) break
      const r = node.getBoundingClientRect()
      if (Math.abs(r.width - last.width) < 2 && Math.abs(r.height - last.height) < 2) continue
      if (r.width >= innerWidth - 2 && r.height >= innerHeight - 2) break
      const box = document.createElement('div')
      box.className = `anc ${kindOf(node)} d${i}`
      boxStyle(box, r)
      ancestorsLayer.appendChild(box)
      last = r
      i++
    }
  }

  let down = null
  let swallowClick = false
  window.addEventListener(
    'pointerdown',
    (e) => {
      if (isOurs(e.target) || e.button !== 0) return
      // With a fresh pick open, clicking the selection again widens it.
      if (!picking && draft && !lasso) {
        const r = draft.els[0].getBoundingClientRect()
        if (draft.els.length === 1 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          e.preventDefault()
          e.stopPropagation()
          swallowClick = true
          const wider = widen(draft.els[0])
          if (wider !== draft.els[0]) reDraft([wider])
        }
        return
      }
      if (!picking) return
      e.preventDefault()
      e.stopPropagation()
      down = { x: e.clientX, y: e.clientY, pencil: e.altKey }
      if (down.pencil) {
        const scene = sceneCache()
        const start = snapPoint(e.clientX, e.clientY, scene)
        lasso = { scene, pen: [e.clientX, e.clientY], points: [start], picks: [] }
        hoverBox.hidden = true
        ancestorsLayer.innerHTML = ''
      }
    },
    true,
  )

  window.addEventListener(
    'pointermove',
    (e) => {
      if (!picking) return
      if (lasso) {
        // The line follows the cursor exactly; only the magnet bends it toward nearby edges.
        const [px, py] = lasso.pen
        if (Math.hypot(e.clientX - px, e.clientY - py) < 2) return
        lasso.pen = [e.clientX, e.clientY]
        lasso.points.push(snapPoint(e.clientX, e.clientY, lasso.scene))
        lasso.picks = magnet(lasso.points, lasso.scene)
        lassoPath.setAttribute('d', linePath(lasso.points, false))
        lassoSvg.classList.remove('snapping')
        lassoSvg.classList.add('drawing')
        drawSelection(lasso.picks)
        return
      }
      if (isOurs(e.target)) return showHover(null)
      const leaf = pageElementAt(e.clientX, e.clientY)
      const el = leaf && smartTarget(leaf)
      if (el !== hoverEl) showHover(el)
    },
    true,
  )

  window.addEventListener(
    'pointerup',
    (e) => {
      if (!picking || !down) return
      e.preventDefault()
      e.stopPropagation()
      if (lasso) {
        const picks = lasso.picks
        settleLasso(lasso.points)
        lasso = null
        if (picks.length) startDraft(picks, [e.clientX, e.clientY])
      } else {
        const leaf = pageElementAt(e.clientX, e.clientY)
        const el = leaf && smartTarget(leaf)
        if (el) startDraft([el], [e.clientX, e.clientY])
      }
      down = null
    },
    true,
  )

  // Swallow the click that follows a pick so links and buttons don't fire.
  window.addEventListener(
    'click',
    (e) => {
      if ((picking || swallowClick) && !isOurs(e.target)) {
        e.preventDefault()
        e.stopPropagation()
      }
      swallowClick = false
    },
    true,
  )

  addEventListener('keydown', (e) => {
    if (e.key === 'Alt' && !altDown) (altDown = true), cursor()
  })
  addEventListener('keyup', (e) => {
    if (e.key === 'Alt') (altDown = false), cursor()
  })
  addEventListener('blur', () => ((altDown = false), cursor()))

  const SNAP_RADIUS = 18

  // Everything visible on screen, measured once per lasso. Works on any DOM: no stamps needed.
  // Wrappers with the same box as their parent are dropped so edges aren't doubled.
  function sceneCache() {
    const out = []
    for (const el of document.body.querySelectorAll('*')) {
      if (isOurs(el) || el instanceof HTMLScriptElement || el instanceof HTMLStyleElement) continue
      const r = el.getBoundingClientRect()
      if (r.width < 8 || r.height < 8) continue
      if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue
      const pr = el.parentElement?.getBoundingClientRect()
      const twin = pr && Math.abs(pr.left - r.left) < 1 && Math.abs(pr.top - r.top) < 1 && Math.abs(pr.width - r.width) < 1 && Math.abs(pr.height - r.height) < 1
      out.push({ el, r, twin })
      if (out.length > 4000) break
    }
    return out
  }

  // The magnetic part: pull a point onto the nearest element edge, harder the closer it is.
  function snapPoint(x, y, scene) {
    let best = null
    let bestD = SNAP_RADIUS
    for (const { r, twin } of scene) {
      if (twin) continue
      const p = nearestOnBorder(x, y, r)
      const d = Math.hypot(p[0] - x, p[1] - y)
      if (d < bestD) (bestD = d), (best = p)
    }
    if (!best) return [x, y]
    // Smoothstep falloff: the line eases onto an edge instead of kinking at the snap radius.
    const t = 1 - bestD / SNAP_RADIUS
    const pull = 0.7 * t * t * (3 - 2 * t)
    return [x + (best[0] - x) * pull, y + (best[1] - y) * pull]
  }

  function nearestOnBorder(x, y, r) {
    const cx = clamp(x, r.left, r.right)
    const cy = clamp(y, r.top, r.bottom)
    if (cx !== x || cy !== y) return [cx, cy] // outside: closest point on the box
    // inside: push out to the nearest side
    const d = [x - r.left, r.right - x, y - r.top, r.bottom - y]
    const i = d.indexOf(Math.min(...d))
    return i === 0 ? [r.left, y] : i === 1 ? [r.right, y] : i === 2 ? [x, r.top] : [x, r.bottom]
  }

  // Which elements does this loop mean?
  // 1. If one element's box matches the loop closely, it's that element, even if the loop was sloppy.
  // 2. Otherwise the outermost elements mostly inside it.
  function magnet(points, scene) {
    if (points.length < 4) return []
    const poly = points
    const box = bounds(poly)
    if (box.width < 12 || box.height < 12) return []
    const candidates = []
    let best = null
    let bestFit = 0
    for (const { el, r, twin } of scene) {
      if (twin) continue
      if (r.right < box.x || r.left > box.x + box.width || r.bottom < box.y || r.top > box.y + box.height) continue
      const fit = iou(r, box)
      if (fit > bestFit && coverage(r, poly) > 0.5) (bestFit = fit), (best = el)
      if (coverage(r, poly) < 0.6) continue
      candidates.push(el)
    }
    if (best && bestFit > 0.62) return [best]
    const keep = candidates.filter((el) => !candidates.some((o) => o !== el && o.contains(el)))
    return keep.slice(0, 12)
  }

  function iou(r, b) {
    const ix = Math.max(0, Math.min(r.right, b.x + b.width) - Math.max(r.left, b.x))
    const iy = Math.max(0, Math.min(r.bottom, b.y + b.height) - Math.max(r.top, b.y))
    const inter = ix * iy
    return inter / (r.width * r.height + b.width * b.height - inter)
  }

  // Share of a rect's sample points that fall inside the polygon.
  function coverage(r, poly) {
    let inside = 0
    const n = 5
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const x = r.left + ((i + 0.5) / n) * r.width
        const y = r.top + ((j + 0.5) / n) * r.height
        if (pointInPoly(x, y, poly)) inside++
      }
    return inside / (n * n)
  }

  // On release the loop closes and fades as the selection outlines take over.
  function settleLasso(points) {
    lassoPath.setAttribute('d', linePath(points, true))
    lassoSvg.classList.remove('drawing')
    lassoSvg.classList.add('snapping')
    setTimeout(() => {
      lassoSvg.classList.remove('snapping')
      lassoPath.setAttribute('d', '')
    }, 220)
  }

  function drawSelection(els, { tone = 'draft' } = {}) {
    selectionLayer.innerHTML = ''
    for (const el of els) {
      const r = el.getBoundingClientRect()
      const box = document.createElement('div')
      box.className = `sel ${tone}`
      Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` })
      selectionLayer.appendChild(box)
    }
  }

  // ---------- drafts and notes ----------
  function startDraft(els, [x, y]) {
    revertDraft()
    const primary = els[0]
    const r = primary.getBoundingClientRect()
    draft = {
      id: shortId(),
      els,
      anchor: { fx: clamp((x - r.x) / r.width, 0, 1), fy: clamp((y - r.y) / r.height, 0, 1) },
      tweaks: [],
      sources: null,
    }
    const d = draft
    Promise.all(els.map(sourceOf)).then((sources) => {
      d.sources = sources
      if (draft === d) renderPop()
    })
    openId = draft.id
    showTweaks = false
    setPicking(false)
    render()
  }

  // Change what a fresh pick points at (click-again to widen) without losing the note.
  function reDraft(els) {
    const keep = draft
    const text = composeText.get(keep.id)
    const r = els[0].getBoundingClientRect()
    const anchorPx = [r.x + r.width, r.y]
    startDraft(els, anchorPx)
    if (!text) return
    composeText.set(draft.id, text)
    const ta = pop.querySelector('textarea')
    if (ta) {
      ta.value = text
      autosize(ta)
      ta.focus()
      ta.setSelectionRange(text.length, text.length)
    }
  }

  function revertDraft() {
    if (!draft) return
    revertTweaks(draft.els[0])
    draft = null
  }

  async function submitDraft(text) {
    if (!draft) return
    const d = draft
    const t = text.trim()
    if (!t && !d.tweaks.length) return
    draft = null // Tweaks stay applied: they now belong to the saved note.
    const sources = d.sources ?? (await Promise.all(d.els.map(sourceOf)))
    send('upsert', {
      id: d.id,
      page: page(),
      text: t || 'Apply these tweaks.',
      anchor: d.anchor,
      targets: d.els.map((el, i) => snapshotWithOriginals(el, sources[i], d.tweaks)),
      tweaks: d.tweaks,
    })
  }

  // Snapshot with pre-tweak styles, so the agent sees what the code currently produces.
  function snapshotWithOriginals(el, source, tweaks) {
    const orig = appliedTweaks.get(el)
    if (!orig) return snapshot(el, source)
    for (const [prop, val] of orig) {
      if (val.value) el.style.setProperty(prop, val.value, val.priority)
      else el.style.removeProperty(prop)
    }
    const clean = snapshot(el, source)
    for (const tw of tweaks) el.style.setProperty(tw.prop, tw.to, 'important')
    return clean
  }

  // ---------- tweaks ----------
  function applyTweak(el, prop, value, list) {
    if (!appliedTweaks.has(el)) appliedTweaks.set(el, new Map())
    const orig = appliedTweaks.get(el)
    if (!orig.has(prop)) orig.set(prop, { value: el.style.getPropertyValue(prop), priority: el.style.getPropertyPriority(prop) })
    el.style.setProperty(prop, value, 'important')
    const existing = list.find((t) => t.prop === prop)
    if (existing) existing.to = value
    else list.push({ prop, from: readProp(el, prop, true), to: value })
  }

  function revertTweaks(el) {
    const orig = el && appliedTweaks.get(el)
    if (!orig) return
    for (const [prop, { value, priority }] of orig) {
      if (value) el.style.setProperty(prop, value, priority)
      else el.style.removeProperty(prop)
    }
    appliedTweaks.delete(el)
  }

  // Value as the code produces it, ignoring our own overrides when asked.
  function readProp(el, prop, original = false) {
    const orig = original && appliedTweaks.get(el)?.get(prop)
    if (orig) {
      const now = el.style.getPropertyValue(prop)
      const pr = el.style.getPropertyPriority(prop)
      if (orig.value) el.style.setProperty(prop, orig.value, orig.priority)
      else el.style.removeProperty(prop)
      const v = getComputedStyle(el).getPropertyValue(prop)
      el.style.setProperty(prop, now, pr)
      return v
    }
    return getComputedStyle(el).getPropertyValue(prop)
  }

  // Saved notes keep their tweaks applied until the agent marks them done.
  function syncSavedTweaks() {
    for (const note of notes) {
      if (note.page !== page()) continue
      const el = note.targets[0] && resolve(note.targets[0])
      if (!el) continue
      // Variants supersede tweaks: the agent folded them into its options.
      if (note.status === 'done' || !note.tweaks?.length || note.variants) {
        if (!(draft && draft.els[0] === el)) revertTweaks(el)
        continue
      }
      for (const tw of note.tweaks) {
        if (el.style.getPropertyValue(tw.prop) !== tw.to) applyTweak(el, tw.prop, tw.to, [])
      }
    }
  }

  // ---------- variants ----------
  function syncVariants() {
    let css = ''
    for (const el of document.querySelectorAll('[data-tack-v]')) el.removeAttribute('data-tack-v')
    for (const note of notes) {
      const v = note.variants
      if (!v || note.page !== page()) continue
      const active = localVariant.get(note.id) ?? v.chosen ?? v.options[0].name
      if (v.kind === 'css') {
        const el = note.targets[0] && resolve(note.targets[0])
        const opt = v.options.find((o) => o.name === active)
        if (!el || !opt) continue
        el.setAttribute('data-tack-v', note.id)
        const sel = `[data-tack-v="${note.id}"]`
        css += opt.css.includes('{') ? opt.css.replaceAll('&', sel) : `${sel}{${importantize(opt.css)}}`
        css += '\n'
      } else {
        registry.set(note.id, active)
      }
    }
    variantStyle.textContent = css
  }

  function setVariant(note, name) {
    localVariant.set(note.id, name)
    syncVariants()
    render()
  }

  // ---------- render ----------
  function render() {
    syncSavedTweaks()
    syncVariants()
    const onPage = notes.filter((n) => n.page === page())
    const here = onPage.filter((n) => showResolved || n.status !== 'done' || n.id === openId)
    const unread = onPage.filter(isUnread).length
    const active = onPage.filter((n) => n.status !== 'done').length
    countEl.hidden = !active
    countEl.textContent = String(active)
    countEl.classList.toggle('attention', unread > 0)
    resolvedBtn.hidden = !onPage.some((n) => n.status === 'done')
    resolvedBtn.classList.toggle('on', showResolved)
    detailsBtn.classList.toggle('on', settings.details === true)
    pop.classList.toggle('details-on', settings.details === true)
    if (settings.details !== undefined) welcome.hidden = true
    renderMarkers(here)
    renderPop()
  }

  function isUnread(note) {
    const seen = readAt[note.id] ?? 0
    return note.id !== openId && note.thread.some((m) => m.from === 'agent' && m.at > seen)
  }

  function markRead(note) {
    readAt[note.id] = Date.now()
    save('tack:read', readAt)
  }

  // Figma-style pins: a teardrop whose point sits on the spot. Hover previews the latest message.
  function renderMarkers(here) {
    markers.innerHTML = ''
    for (const note of here) {
      const el = note.targets[0] && resolve(note.targets[0])
      const m = document.createElement('button')
      m.className = `marker ${note.status}${openId === note.id ? ' open' : ''}${el ? '' : ' lost'}${isUnread(note) ? ' unread' : ''}`
      m.innerHTML = `<span>${note.n}</span>`
      m.dataset.id = note.id
      m.onclick = () => {
        revertDraft()
        openId = openId === note.id ? null : note.id
        showTweaks = false
        peek.hidden = true
        render()
      }
      m.onpointerenter = () => showPeek(note, m)
      m.onpointerleave = () => (peek.hidden = true)
      markers.appendChild(m)
    }
    if (draft) {
      const m = document.createElement('div')
      m.className = 'marker draft open'
      m.innerHTML = '<span>+</span>'
      m.dataset.id = draft.id
      markers.appendChild(m)
    }
    position()
  }

  function showPeek(note, pin) {
    if (openId === note.id) return
    const last = note.thread.at(-1)
    if (!last) return
    peek.innerHTML = `${who(last.from)}<div class="text">${esc(last.text)}</div>`
    peek.hidden = false
    const r = pin.getBoundingClientRect()
    const x = r.right + 8 + 240 > innerWidth ? r.left - 8 - 240 : r.right + 8
    peek.style.translate = `${x}px ${clamp(r.top, 8, innerHeight - peek.offsetHeight - 8)}px`
  }

  function who(from, at) {
    const name = from === 'agent' ? 'Agent' : 'You'
    return `<div class="who"><i class="av ${from}">${from === 'agent' ? ICON.spark : ICON.person}</i><b>${name}</b>${at ? `<time>${ago(at)}</time>` : ''}</div>`
  }

  function renderPop() {
    const note = notes.find((n) => n.id === openId)
    if (!draft && !note) {
      pop.hidden = true
      selectionLayer.innerHTML = ''
      return
    }
    const targets = draft ? draft.els : note.targets.map(resolve).filter(Boolean)
    const infos = draft ? draft.els.map((el, i) => snapshot(el, draft.sources?.[i])) : note.targets
    drawSelection(targets, { tone: draft ? 'draft' : note.status })

    const tweaks = draft ? draft.tweaks : note.tweaks ?? []
    const messages = note?.thread ?? []
    const v = note?.variants
    const active = v ? localVariant.get(note.id) ?? v.chosen ?? v.options[0].name : null

    // Server updates re-render this popover; never lose what's being typed.
    const key = draft?.id ?? note.id
    const keyChanged = pop.hidden || pop.dataset.key !== key
    const prevTa = pop.querySelector('textarea')
    const hadFocus = prevTa && root.activeElement === prevTa
    const caret = prevTa ? [prevTa.selectionStart, prevTa.selectionEnd] : null
    if (prevTa && pop.dataset.key === key) composeText.set(key, prevTa.value)
    const threadScroll = pop.querySelector('.thread')?.scrollTop

    if (note) markRead(note)
    pop.dataset.key = key
    pop.innerHTML = `
      <div class="head">
      <div class="targets">${infos
        .slice(0, 3)
        .map((t) => `<div class="target"><b>${esc(t.component ?? friendlyName(t.tag))}</b><span class="detail">${esc(shortSrc(t.src) ? `${shortSrc(t.src)}:${t.src.split(':').slice(-2, -1)}` : t.selector)}</span></div>`)
        .join('')}${infos.length > 3 ? `<div class="target more">+${infos.length - 3}</div>` : ''}</div>
        ${note ? `<button class="resolve${note.status === 'done' ? ' on' : ''}" title="${note.status === 'done' ? 'Reopen' : 'Resolve'}">${ICON.check}</button><button class="del" title="Delete">${ICON.trash}</button>` : ''}
        <button class="x" title="Close (Esc)">${ICON.close}</button>
      </div>
      ${messages.length ? `<div class="thread">${messages.map((m) => `<div class="msg ${m.from}">${who(m.from, m.at)}<div class="text">${esc(m.text)}</div></div>`).join('')}${statusLine(note)}</div>` : ''}
      ${
        v
          ? `<div class="variants">${v.options
              .map((o, i) => `<button class="v${o.name === active ? ' on' : ''}" data-v="${esc(o.name)}" title="${i + 1}">${esc(o.name)}</button>`)
              .join('')}<button class="keep" ${v.chosen === active ? 'disabled' : ''}>Keep</button></div>`
          : ''
      }
      ${showTweaks && targets[0] ? `<div class="tweaks">${tweakRows(targets[0])}</div>` : ''}
      ${tweaks.length && !showTweaks && !v ? `<div class="tweak-sum">${tweaks.map((t) => `<span>${esc(t.prop)} <b>${esc(t.to)}</b></span>`).join('')}</div>` : ''}
      <div class="compose">
        <textarea rows="1" placeholder="${draft ? 'Add a comment' : 'Reply'}"></textarea>
        <button class="tw ${showTweaks ? 'on' : ''}" title="Tweak">${ICON.sliders}</button>
        <button class="send" title="Send (Enter)" disabled>${ICON.send}</button>
      </div>`
    pop.hidden = false

    const ta = pop.querySelector('textarea')
    ta.value = composeText.get(key) ?? ''
    autosize(ta)
    const sendBtn = pop.querySelector('.send')
    const canSend = () => !!ta.value.trim() || (draft && draft.tweaks.length > 0)
    sendBtn.disabled = !canSend()
    const submit = () => {
      if (!canSend()) return
      const text = ta.value
      composeText.delete(key)
      ta.value = ''
      sendBtn.disabled = true
      if (draft) submitDraft(text)
      else send('say', { id: note.id, text })
    }
    ta.oninput = () => {
      composeText.set(key, ta.value)
      sendBtn.disabled = !canSend()
      autosize(ta)
    }
    ta.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        submit()
      }
      if (e.key === 'Escape') close()
      e.stopPropagation()
    }
    sendBtn.onclick = submit
    pop.querySelector('.x').onclick = close
    const resolveBtn = pop.querySelector('.resolve')
    if (resolveBtn)
      resolveBtn.onclick = () => {
        if (note.status === 'done') send('say', { id: note.id, text: 'Reopened.' })
        else {
          send('resolve', { id: note.id })
          openId = null
        }
      }
    const thread = pop.querySelector('.thread')
    if (thread) thread.scrollTop = threadScroll ?? thread.scrollHeight
    if ((hadFocus && !keyChanged) || (!showTweaks && keyChanged)) {
      ta.focus()
      if (caret && hadFocus && !keyChanged) ta.setSelectionRange(caret[0], caret[1])
    }

    pop.querySelector('.tw').onclick = () => {
      showTweaks = !showTweaks
      renderPop()
    }
    const del = pop.querySelector('.del')
    if (del)
      del.onclick = () => {
        const el = note.targets[0] && resolve(note.targets[0])
        if (el) revertTweaks(el)
        send('delete', { id: note.id })
        openId = null
      }
    for (const b of pop.querySelectorAll('.v')) b.onclick = () => setVariant(note, b.dataset.v)
    const keep = pop.querySelector('.keep')
    if (keep) keep.onclick = () => send('choose', { id: note.id, name: active })

    for (const row of pop.querySelectorAll('.row')) bindRow(row, targets[0], tweaks, note)
    position()
  }

  // Delivery receipt under the thread: Sent → Seen → Working → (the reply) / Done.
  function statusLine(note) {
    if (!note) return ''
    const last = note.thread.at(-1)
    if (note.status === 'working') return `<div class="status working"><span>Working</span></div>`
    if (note.status === 'done') return `<div class="status">Done</div>`
    if (note.status !== 'open' || last?.from !== 'you') return ''
    const seen = note.seenAt && note.seenAt >= last.at
    return `<div class="status">${seen ? 'Seen' : 'Sent'}</div>`
  }

  function close() {
    revertDraft()
    openId = null
    showTweaks = false
    render()
  }

  // ---------- tweak controls ----------
  function tweakRows(el) {
    const cs = getComputedStyle(el)
    const flexy = /flex|grid/.test(cs.display)
    const rows = TWEAKS.filter((t) => !t.when || t.when(cs, flexy))
    return rows
      .map((t) => {
        const val = cs.getPropertyValue(t.prop)
        if (t.type === 'color') return `<label class="row" data-prop="${t.prop}" data-type="color"><span>${t.label}</span><input type="color" value="${toHex(val)}"></label>`
        const num = parseFloat(val)
        return `<label class="row" data-prop="${t.prop}" data-type="num"><span class="scrub">${t.label}</span><input type="number" min="${t.min}" max="${t.max}" step="${t.step}" value="${Number.isFinite(num) ? round(num, t.step) : 0}"></label>`
      })
      .join('')
  }

  function bindRow(row, el, list, note) {
    const prop = row.dataset.prop
    const spec = TWEAKS.find((t) => t.prop === prop)
    const input = row.querySelector('input')
    const commit = () => {
      const value = row.dataset.type === 'color' ? input.value : `${clamp(Number(input.value), spec.min, spec.max)}${spec.unit}`
      applyTweak(el, prop, value, list)
      if (note) queueNoteTweaks(note, list)
      position()
    }
    input.oninput = commit
    input.onkeydown = (e) => e.stopPropagation()
    const label = row.querySelector('.scrub')
    if (label) {
      // Drag the label left/right to scrub the value.
      label.onpointerdown = (e) => {
        e.preventDefault()
        const startX = e.clientX
        const start = Number(input.value)
        label.setPointerCapture(e.pointerId)
        label.onpointermove = (m) => {
          const fine = m.shiftKey ? 0.1 : 1
          input.value = round(clamp(start + ((m.clientX - startX) / 6) * spec.step * fine, spec.min, spec.max), spec.step)
          commit()
        }
        label.onpointerup = () => (label.onpointermove = null)
      }
    }
  }

  let tweakTimer = null
  function queueNoteTweaks(note, list) {
    clearTimeout(tweakTimer)
    tweakTimer = setTimeout(() => {
      send('upsert', { id: note.id, tweaks: list })
    }, 500)
  }

  // ---------- layout ----------
  function position() {
    for (const m of markers.children) {
      const id = m.dataset.id
      let el = null
      let anchor = { fx: 1, fy: 0 }
      if (draft && id === draft.id) {
        el = draft.els[0]
        anchor = draft.anchor
      } else {
        const note = notes.find((n) => n.id === id)
        if (!note) continue
        el = note.targets[0] && resolve(note.targets[0])
        anchor = note.anchor ?? anchor
      }
      if (!el) {
        m.style.display = 'none'
        continue
      }
      const r = el.getBoundingClientRect()
      m.style.display = ''
      // `translate` (not `transform`): the hover `scale` then grows the marker in place
      // instead of scaling its offset from the corner of the screen.
      m.style.translate = `${r.x + anchor.fx * r.width}px ${r.y + anchor.fy * r.height - 26}px`
    }

    if (!pop.hidden) {
      // Beside the selection, never on top of it: right, then left, then below, then above.
      const els = draft ? draft.els : notes.find((n) => n.id === openId)?.targets.map(resolve).filter(Boolean)
      if (els?.length) {
        let r = els[0].getBoundingClientRect()
        for (const el of els.slice(1)) {
          const q = el.getBoundingClientRect()
          r = { left: Math.min(r.left, q.left), top: Math.min(r.top, q.top), right: Math.max(r.right, q.right), bottom: Math.max(r.bottom, q.bottom) }
        }
        const pw = pop.offsetWidth
        const ph = pop.offsetHeight
        const gap = 14
        const fitsY = (y) => clamp(y, 12, innerHeight - ph - 12)
        let x, y
        if (r.right + gap + pw <= innerWidth - 12) (x = r.right + gap), (y = fitsY(r.top))
        else if (r.left - gap - pw >= 12) (x = r.left - gap - pw), (y = fitsY(r.top))
        else if (r.bottom + gap + ph <= innerHeight - 12) (x = clamp(r.left, 12, innerWidth - pw - 12)), (y = r.bottom + gap)
        else (x = clamp(r.left, 12, innerWidth - pw - 12)), (y = Math.max(12, r.top - gap - ph))
        pop.style.transform = `translate(${x}px, ${y}px)`
      }
    }

    const sel = draft ? draft.els : notes.find((n) => n.id === openId)?.targets.map(resolve).filter(Boolean)
    if (sel && !lasso) {
      ;[...selectionLayer.children].forEach((box, i) => {
        const el = sel[i]
        if (!el) return
        const r = el.getBoundingClientRect()
        Object.assign(box.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` })
      })
    }
  }

  // Elements move (scroll, layout, HMR); follow them cheaply.
  let raf = 0
  const follow = () => {
    cancelAnimationFrame(raf)
    raf = requestAnimationFrame(position)
  }
  addEventListener('scroll', follow, true)
  addEventListener('resize', follow)
  new MutationObserver((records) => {
    if (records.every((r) => isOurs(r.target))) return
    follow()
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style'] })
  addEventListener('popstate', () => setTimeout(render, 50))

  // ---------- keys ----------
  addEventListener(
    'keydown',
    (e) => {
      const typing = e.composedPath().some((n) => n instanceof HTMLElement && (n.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName)))
      if (typing) return
      if (e.code === 'KeyC' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        setPicking(!picking)
      } else if (e.shiftKey && e.code === 'KeyC') {
        e.preventDefault()
        copyNotes()
      } else if (e.key === 'Escape') {
        if (picking) setPicking(false)
        else close()
      } else if (/^[1-9]$/.test(e.key) && openId) {
        const note = notes.find((n) => n.id === openId)
        const opt = note?.variants?.options[Number(e.key) - 1]
        if (opt) setVariant(note, opt.name)
      }
    },
    true,
  )

  pickBtn.onclick = () => setPicking(!picking)
  detailsBtn.onclick = () => send('settings', { details: settings.details !== true })
  for (const b of welcome.querySelectorAll('button'))
    b.onclick = () => {
      welcome.hidden = true
      send('settings', { details: b.dataset.details === 'true' })
    }
  resolvedBtn.onclick = () => {
    showResolved = !showResolved
    render()
  }
  $('.copy').onclick = copyNotes
  countEl.onclick = () => {
    const next = notes.find((n) => n.page === page() && n.status === 'answered') ?? notes.find((n) => n.page === page() && n.status !== 'done')
    if (next) {
      openId = next.id
      render()
      resolve(next.targets[0])?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }

  async function copyNotes() {
    const text = formatNotes(notes.filter((n) => n.status !== 'done'))
    await navigator.clipboard.writeText(text)
    dock.classList.add('copied')
    setTimeout(() => dock.classList.remove('copied'), 700)
  }
}

// ---------- React variants bridge ----------
function createRegistry() {
  const active = new Map()
  const subs = new Set()
  return {
    get: (id) => active.get(id),
    set(id, name) {
      if (active.get(id) === name) return
      active.set(id, name)
      for (const fn of subs) fn()
    },
    subscribe(fn) {
      subs.add(fn)
      return () => subs.delete(fn)
    },
  }
}

// ---------- helpers ----------
function linePath(pts, closed) {
  if (!pts.length) return ''
  return `M${pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}${closed ? 'Z' : ''}`
}

function pointInPoly(x, y, poly) {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
function bounds(pts) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x), y0 = Math.min(y0, y), x1 = Math.max(x1, x), y1 = Math.max(y1, y)
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}
function clamp(v, a, b) {
  return Math.min(b, Math.max(a, v))
}
function round(v, step) {
  const d = String(step).split('.')[1]?.length ?? 0
  return Number(v.toFixed(d))
}
function shortId() {
  return Math.random().toString(36).slice(2, 7)
}
// What a non-developer would call this element.
const NAMES = { a: 'Link', button: 'Button', img: 'Image', picture: 'Image', svg: 'Icon', video: 'Video', input: 'Input', textarea: 'Text field', select: 'Dropdown', label: 'Label', h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading', p: 'Text', span: 'Text', li: 'List item', ul: 'List', ol: 'List', nav: 'Navigation', header: 'Header', footer: 'Footer', section: 'Section', article: 'Card', aside: 'Sidebar', form: 'Form', table: 'Table', main: 'Page', figure: 'Figure' }
function friendlyName(tag) {
  return NAMES[tag] ?? 'Element'
}

function load(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback
  } catch {
    return fallback
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {}
}
function ago(at) {
  const s = Math.max(0, (Date.now() - at) / 1000)
  if (s < 45) return 'now'
  if (s < 3600) return `${Math.round(s / 60)}m`
  if (s < 86400) return `${Math.round(s / 3600)}h`
  return `${Math.round(s / 86400)}d`
}

// Short form for chips: drop absolute prefixes up to a src/app/components-ish folder.
function shortSrc(src) {
  if (!src) return null
  const s = src.replace(/(:\d+){1,2}$/, '')
  const m = s.match(/(?:^|\/)((?:src|app|pages|components|lib|ui)\/.*)$/)
  return m ? m[1] : s.split('/').slice(-2).join('/')
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
}
function autosize(ta) {
  ta.style.height = 'auto'
  ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`
}
function importantize(decls) {
  return decls
    .split(';')
    .map((d) => d.trim())
    .filter(Boolean)
    .map((d) => (d.includes('!important') ? d : `${d} !important`))
    .join(';')
}
function toHex(rgb) {
  const m = rgb.match(/[\d.]+/g)
  if (!m) return '#000000'
  return `#${m
    .slice(0, 3)
    .map((n) => Math.round(Number(n)).toString(16).padStart(2, '0'))
    .join('')}`
}

const TWEAKS = [
  { prop: 'padding-block', label: 'Pad Y', min: 0, max: 160, step: 1, unit: 'px' },
  { prop: 'padding-inline', label: 'Pad X', min: 0, max: 160, step: 1, unit: 'px' },
  { prop: 'gap', label: 'Gap', min: 0, max: 160, step: 1, unit: 'px', when: (cs, flexy) => flexy },
  { prop: 'margin-block', label: 'Margin Y', min: -80, max: 160, step: 1, unit: 'px' },
  { prop: 'font-size', label: 'Size', min: 8, max: 120, step: 1, unit: 'px' },
  { prop: 'font-weight', label: 'Weight', min: 100, max: 900, step: 100, unit: '' },
  { prop: 'line-height', label: 'Leading', min: 8, max: 160, step: 1, unit: 'px' },
  { prop: 'letter-spacing', label: 'Tracking', min: -4, max: 8, step: 0.1, unit: 'px' },
  { prop: 'border-radius', label: 'Radius', min: 0, max: 64, step: 1, unit: 'px' },
  { prop: 'opacity', label: 'Opacity', min: 0, max: 1, step: 0.05, unit: '' },
  { prop: 'color', label: 'Text', type: 'color' },
  { prop: 'background-color', label: 'Fill', type: 'color' },
]

const ICON = {
  code: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5"/></svg>',
  check: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M5.5 8.2l1.7 1.7 3.3-3.6"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/></svg>',
  send: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M8 12.5v-9M4.5 7L8 3.5 11.5 7"/></svg>',
  person: '<svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><circle cx="8" cy="5.5" r="3"/><path d="M2.5 14c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5z"/></svg>',
  spark: '<svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M8 1.5c.5 3.4 2.6 5.5 6 6-3.4.5-5.5 2.6-6 6-.5-3.4-2.6-5.5-6-6 3.4-.5 5.5-2.6 6-6z"/></svg>',
  pick: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5c3.3 0 5.5 1.6 5.5 3.6S11.3 9.7 8 9.7 2.5 8.1 2.5 6.1 4.7 2.5 8 2.5Z"/><path d="M5 9.2c-.6 1.1-.4 2.4.6 3.1 1 .8 2.2.6 2.6-.4"/></svg>',
  copy: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v5A1.5 1.5 0 0 0 4 9.5h.5"/></svg>',
  sliders: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M3 4.5h10M3 11.5h10"/><circle cx="6" cy="4.5" r="1.6" fill="var(--bg)"/><circle cx="10" cy="11.5" r="1.6" fill="var(--bg)"/></svg>',
  trash: '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.1a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.1"/></svg>',
}

const STYLES = `
:host { all: initial; }
[hidden] { display: none !important; }
* { box-sizing: border-box; }
.layer, .dock, .pop { font: 500 12px/16px ui-sans-serif, system-ui, -apple-system, sans-serif; -webkit-font-smoothing: antialiased; }
:host, .layer, .dock {
  --accent: #589ADA; --amber: #FAD333; --green: #7ED77C; --grey: #C4BDBD; --ink: #00220A;
  --component: #9747FF; --frame: rgba(120,124,132,.7);
  --bg: #fff; --fg: #15171a; --muted: #6b7079; --line: rgba(15,17,20,.1); --soft: rgba(15,17,20,.05);
  --shadow: 0 1px 2px rgba(0,0,0,.06), 0 8px 24px rgba(0,0,0,.12);
}
@media (prefers-color-scheme: dark) {
  :host, .layer, .dock { --bg: #1b1d21; --fg: #eef0f3; --muted: #9aa0aa; --line: rgba(255,255,255,.1); --soft: rgba(255,255,255,.06); --shadow: 0 1px 2px rgba(0,0,0,.4), 0 8px 24px rgba(0,0,0,.5); }
}
.layer { position: fixed; inset: 0; pointer-events: none; }
/* Picker: no labels. Kind is carried by colour and line quality (Figma conventions). */
.hover { position: fixed; border-radius: 3px; border: 1.5px solid var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); transition: left .08s ease-out, top .08s ease-out, width .08s ease-out, height .08s ease-out; }
.hover.component { border-color: var(--component); background: color-mix(in srgb, var(--component) 7%, transparent); }
.hover.frame { border: 1.5px dashed var(--frame); background: transparent; }
.ancestors { position: fixed; inset: 0; }
.anc { position: fixed; border-radius: 3px; border: 1px dashed var(--frame); }
.anc.component { border: 1px solid color-mix(in srgb, var(--component) 55%, transparent); }
.anc.element { border: 1px solid color-mix(in srgb, var(--accent) 35%, transparent); }
.anc.d1 { opacity: .6; } .anc.d2 { opacity: .35; }
@media (prefers-reduced-motion: reduce) { .hover { transition: none; } }
.sel { position: fixed; border-radius: 4px; border: 1.5px solid var(--accent); background: color-mix(in srgb, var(--accent) 7%, transparent); transition: left .18s cubic-bezier(.2,.8,.2,1), top .18s cubic-bezier(.2,.8,.2,1), width .18s cubic-bezier(.2,.8,.2,1), height .18s cubic-bezier(.2,.8,.2,1); }
.sel.working { border-color: var(--amber); background: color-mix(in srgb, var(--amber) 7%, transparent); }
.sel.answered { border-color: var(--green); background: color-mix(in srgb, var(--green) 7%, transparent); }
.sel.done { border-color: var(--grey); background: transparent; border-style: dashed; }
.lasso { position: fixed; inset: 0; overflow: visible; }
.lasso path { fill: color-mix(in srgb, var(--accent) 6%, transparent); stroke: var(--accent); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
.lasso.snapping path { opacity: 0; transition: opacity .2s ease-out; }
.markers { position: fixed; inset: 0; }
/* Pins: Figma-style teardrops; the sharp corner is the spot. */
.marker { position: fixed; left: 0; top: 0; width: 26px; height: 26px; border-radius: 13px 13px 13px 2px; border: 0; background: var(--bg); color: var(--fg); font: 600 11px/26px ui-sans-serif, system-ui, sans-serif; text-align: center; padding: 0; cursor: pointer; pointer-events: auto; box-shadow: var(--shadow), 0 0 0 1px var(--line); transform-origin: 0 100%; transition: scale .12s ease-out; }
.marker:hover { scale: 1.1; }
.marker:active { scale: .96; }
.marker.open { box-shadow: var(--shadow), 0 0 0 2px var(--accent); }
.marker.working { box-shadow: var(--shadow), 0 0 0 2px var(--amber); animation: pulse 1.4s ease-in-out infinite; }
.marker.done { opacity: .55; }
.marker.unread::after { content: ""; position: absolute; top: -2px; right: -2px; width: 9px; height: 9px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 2px var(--bg); }
.marker.draft { background: var(--fg); color: var(--bg); pointer-events: none; }
.peek { position: fixed; left: 0; top: 0; width: 240px; padding: 8px 10px; border-radius: 10px; background: var(--bg); color: var(--fg); box-shadow: var(--shadow), 0 0 0 1px var(--line); pointer-events: none; display: grid; gap: 4px; }
.peek .text { font-size: 12px; line-height: 16px; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
@keyframes pulse { 50% { box-shadow: 0 0 0 6px color-mix(in srgb, var(--amber) 25%, transparent); } }
@media (prefers-reduced-motion: reduce) { .marker.working { animation: none; } .lasso path { transition: none !important; } .sel { transition: none; } }
.pop { position: fixed; left: 0; top: 0; width: 320px; background: var(--bg); color: var(--fg); border-radius: 12px; box-shadow: var(--shadow), 0 0 0 1px var(--line); pointer-events: auto; overflow: hidden; }
.head { display: flex; align-items: center; gap: 2px; padding: 8px 8px 8px 14px; border-bottom: 1px solid var(--line); }
.head button { position: relative; width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 7px; background: none; color: var(--muted); cursor: pointer; flex: none; transition-property: color, background-color, scale; transition-duration: .15s; transition-timing-function: ease-out; }
.head button:active, .compose button:active, .variants button:active { scale: .96; }
.head button:hover { background: var(--soft); color: var(--fg); }
.head .resolve.on { color: var(--green); }
.targets { flex: 1; min-width: 0; display: grid; gap: 2px; margin-right: 6px; }
.target { display: flex; gap: 6px; min-width: 0; }
.target b { font-weight: 600; flex: none; }
.target .detail { opacity: 0; transition: opacity .15s ease-out; }
.head:hover .detail, .pop.details-on .detail { opacity: 1; }
.target span { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; }
.target.more { color: var(--muted); }
.thread { padding: 14px 14px 16px; display: grid; gap: 16px; max-height: 280px; overflow: auto; overscroll-behavior: contain; }
.msg { display: grid; gap: 4px; }
.msg .text, .peek .text { color: var(--fg); font-size: 13px; line-height: 18px; white-space: pre-wrap; word-break: break-word; text-wrap: pretty; }
.msg .text { padding-left: 26px; }
.who { display: flex; align-items: center; gap: 8px; font-size: 12px; line-height: 18px; }
.who b { font-weight: 600; }
.who time { color: var(--muted); font-size: 11px; font-variant-numeric: tabular-nums; margin-left: -2px; }
.av { width: 18px; height: 18px; border-radius: 9px; display: grid; place-items: center; flex: none; }
.av.you { background: var(--fg); color: var(--bg); }
.av.agent { background: var(--accent); color: var(--ink); }
.status { font-size: 11px; line-height: 14px; color: var(--muted); margin-top: -8px; padding-left: 26px; }
.status.working span { background: linear-gradient(90deg, var(--muted) 0%, var(--muted) 40%, var(--fg) 50%, var(--muted) 60%, var(--muted) 100%); background-size: 250% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: shimmer 1.6s linear infinite; }
@keyframes shimmer { from { background-position: 100% 0; } to { background-position: -150% 0; } }
@media (prefers-reduced-motion: reduce) { .status.working span { animation: none; color: var(--muted); background: none; } }
.variants { display: flex; flex-wrap: wrap; gap: 6px; padding: 12px 14px; border-top: 1px solid var(--line); }
.variants button { height: 30px; border: 0; border-radius: 8px; padding: 0 11px; background: var(--soft); color: var(--fg); font: 500 12px/30px ui-sans-serif, system-ui, sans-serif; cursor: pointer; transition-property: color, background-color, scale; transition-duration: .15s; transition-timing-function: ease-out; }
.variants button.on { background: var(--fg); color: var(--bg); }
.variants .keep { margin-left: auto; background: var(--accent); color: var(--ink); }
.variants .keep:disabled { opacity: .4; cursor: default; }
.tweaks { padding: 8px 14px 10px; border-top: 1px solid var(--line); display: grid; gap: 2px; }
.row { display: grid; grid-template-columns: 1fr 72px; align-items: center; gap: 8px; height: 26px; }
.row span { color: var(--muted); user-select: none; }
.row .scrub { cursor: ew-resize; }
.row input[type=number] { width: 72px; height: 22px; border: 0; border-radius: 6px; background: var(--soft); color: var(--fg); font: 500 12px/16px ui-monospace, Menlo, monospace; padding: 0 6px; text-align: right; font-variant-numeric: tabular-nums; }
.row input[type=color] { width: 72px; height: 22px; border: 0; padding: 0; background: none; border-radius: 6px; cursor: pointer; }
.tweak-sum { padding: 10px 14px; border-top: 1px solid var(--line); display: flex; flex-wrap: wrap; gap: 4px 10px; color: var(--muted); font: 11px/16px ui-monospace, Menlo, monospace; }
.tweak-sum b { color: var(--fg); font-weight: 500; }
.compose { display: flex; align-items: flex-end; gap: 4px; padding: 10px 10px 10px 14px; border-top: 1px solid var(--line); }
.compose textarea { flex: 1; resize: none; border: 0; outline: none; background: none; color: var(--fg); font: 13px/18px ui-sans-serif, system-ui, sans-serif; padding: 3px 0; min-height: 24px; }
.compose textarea::placeholder { color: var(--muted); }
.compose button, .dock button { width: 28px; height: 28px; display: grid; place-items: center; border: 0; border-radius: 7px; background: none; color: var(--muted); cursor: pointer; flex: none; transition-property: color, background-color, scale; transition-duration: .15s; transition-timing-function: ease-out; }
.compose button:hover, .dock button:hover { background: var(--soft); color: var(--fg); }
.compose button.on { color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
.compose .send { border-radius: 14px; background: var(--accent); color: var(--ink); }
.compose .send:hover { background: var(--accent); color: var(--ink); filter: brightness(1.05); }
.compose .send:disabled { background: var(--soft); color: var(--muted); cursor: default; filter: none; }
.dock { position: fixed; right: 16px; bottom: 16px; display: flex; align-items: center; gap: 2px; padding: 4px; border-radius: 12px; background: var(--bg); box-shadow: var(--shadow), 0 0 0 1px var(--line); pointer-events: auto; transition: scale .15s ease-out; }
.welcome { position: fixed; right: 16px; bottom: 64px; width: 220px; padding: 12px; display: grid; gap: 10px; border-radius: 12px; background: var(--bg); color: var(--fg); box-shadow: var(--shadow), 0 0 0 1px var(--line); pointer-events: auto; font: 500 12px/16px ui-sans-serif, system-ui, sans-serif; }
.welcome b { font-weight: 600; font-size: 13px; }
.welcome div { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.welcome button { height: 30px; border: 0; border-radius: 8px; background: var(--soft); color: var(--fg); font: inherit; cursor: pointer; transition-property: background-color, scale; transition-duration: .15s; }
.welcome button:hover { background: color-mix(in srgb, var(--fg) 12%, transparent); }
.welcome button:active { scale: .96; }
.dock button.on { background: var(--accent); color: var(--ink); }
.dock.copied { scale: 1.04; }
.count { min-width: 22px; height: 22px; padding: 0 6px; border-radius: 11px; display: grid; place-items: center; background: var(--soft); color: var(--fg); font-weight: 600; font-variant-numeric: tabular-nums; cursor: pointer; }
.count.attention { background: var(--green); color: var(--ink); }
`
