// Runs in the page's own JS world, so the panel can read React/Vue/Svelte dev info.
// If the Tack server isn't running, nothing happens.
if (!window.__tackMounted) import('http://127.0.0.1:7357/tack.js').catch(() => {})
