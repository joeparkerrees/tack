// Toolbar click: load Tack on the current tab, for pages outside localhost.
chrome.action.onClicked.addListener((tab) => {
  if (!tab.id) return
  chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    func: () => {
      if (!window.__tackMounted) import('http://127.0.0.1:7357/tack.js').catch((e) => console.warn('[tack] server not reachable', e))
    },
  })
})
