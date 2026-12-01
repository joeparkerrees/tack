# Tack

Pin notes to real elements in your running app. Each note carries the element's source location, component and styles, plus any values you dragged into place. Your agent answers on the element, offers options you flip between in place, and writes the one you keep into the code.

Nothing goes into your projects. Tack sits above them:

| Piece | Job |
|---|---|
| **Tack server** (`src/server.js`, port 7357) | Stores notes in `~/.tack/notes.json`, serves the panel, and connects the page to the agent. Started automatically by the MCP server. |
| **MCP server** (`src/mcp.js`) | The agent's tools. Runs in whichever project Claude is open in, and maps the paths the browser reports to files in that project. |
| **Panel** (`/tack.js`) | Loaded into the page by the Chrome extension, by `/tack` through Claude in Chrome, or by one line in the console. |

## Setup (once)

```sh
cd ~/playground/tack && npm install
claude mcp add -s user tack -- node ~/playground/tack/src/mcp.js
cp -r skills/tack ~/.claude/skills/
```

Optional: load `extension/` in `chrome://extensions` (Developer mode, then Load unpacked). It loads the panel automatically on `localhost`, `127.0.0.1`, `*.localhost` and `*.test`; click its icon to load it on any other tab.

Without the extension, `/tack` loads the panel into your dev tab for you, or you can paste this into the console:

```js
import('http://127.0.0.1:7357/tack.js')
```

## Where source locations come from

At runtime, from the framework's own development info, with no build step:

- **React** (any bundler: Vite, Next, webpack, Turbopack): React 19's record of where each JSX element was created, mapped back through the source map. React 18 with Babel's dev transform: `_debugSource`.
- **Vue:** the component's `__file`.
- **Svelte:** `__svelte_meta`.
- **Anything else** (plain HTML, production builds): no file:line, but the note still has the selector, text and styles, which the agent uses to find the code.

There's also an optional Vite plugin (`import tack from 'tack'`) that stamps every JSX element with an exact `data-tack="file:line:col"`. It's only worth it for JSX that the runtime lookup can't see.

## Use

Press <kbd>C</kbd> (as in Figma) or the dock button, then:

- **Hover** to see the element you most likely mean. Nothing is labelled. Colour and line style show what it is: purple for a component, blue for an element, dashed grey for a plain wrapper frame. The faint outlines around it show what it's nested in.
- **Click** to pick it. **Click it again** to widen to the next level up (list item, then list, then card).
- **Hold <kbd>⌥</kbd>** for the pencil, and draw a loop round something. The line smooths itself as you draw, Illustrator style, and eases onto element edges. When you let go it settles, and the selection snaps to what you circled.
- <kbd>Enter</kbd> sends the note. The sliders icon opens live tweaks (drag a label to scrub). <kbd>1</kbd> to <kbd>9</kbd> flip between variants, <kbd>⇧C</kbd> copies notes as Markdown, and <kbd>Esc</kbd> closes.

Pins work like Figma comments: a teardrop whose point marks the spot. Hover a pin to preview the latest message; a blue dot means a reply you haven't read. Under each thread, a line shows Sent, Seen, Working or Done. Resolve a thread with ✓ and it leaves the page; the dock's ✓ shows resolved threads again.

Thread headers show a plain name (the component, or Button, Link, Heading…). File paths and selectors appear when you hover the header. The first time you comment, Tack asks whether to show them always instead; the dock's `</>` button changes it later. The choice is saved on the Tack server, so it applies on every site.

## Agent tools

- `tack_wait` waits for notes, then returns them as Markdown with project-relative paths.
- `tack_notes` lists notes without waiting.
- `tack_reply` replies on an element and sets its status (`working`, `answered`, `done`).
- `tack_variants` offers CSS or code options to flip between in place.

Notes are tagged with the page origin, so several apps can run at once. Pass `origin` to scope.

## Code variants

```jsx
<Variants note="k3f9a" options={{ Pair: <Actions />, Single: <PrimaryOnly />, Link: <WithLink /> }} />
```

`src/react.js` is about 30 lines with no dependencies. The agent copies it next to the component, wraps the options, and deletes both once you keep one, so nothing stays in the project. Without the panel, the first option renders.

## Demo

```sh
npx vite demo --port 5199   # no Tack plugin; load the panel with the extension or /tack
```

## Limits

- It needs a DOM. For native apps, use Hex Annotate.
- An `https://` page on a public host can't load the panel from `http://127.0.0.1` (mixed content). Local dev servers are fine.
