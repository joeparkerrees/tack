// Code variants an agent writes in place, for structural options CSS can't express.
//
//   <Variants note="k3f9a" options={{ A: <Hero />, B: <HeroSplit />, C: <HeroCentered /> }} />
//
// Tack's panel lists the options on note k3f9a; flipping between them re-renders here.
// After you keep one, the agent replaces this with the winner. In production builds the
// panel is absent and the first option renders.

import { useSyncExternalStore } from 'react'

const noop = () => () => {}

// Same shape the panel creates; whichever loads first makes it.
function registry() {
  if (typeof window === 'undefined') return undefined
  if (!window.__tack) {
    const active = new Map()
    const subs = new Set()
    window.__tack = {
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
  return window.__tack
}

export function Variants({ note, options }) {
  const reg = registry()
  const names = Object.keys(options)
  const active = useSyncExternalStore(
    reg ? reg.subscribe : noop,
    () => reg?.get(note),
    () => undefined,
  )
  return options[active] ?? options[names[0]] ?? null
}
