---
name: tack
description: Start or run a design review loop with Tack (/tack), where the user pins notes to real DOM elements in their running app and you answer in place. Use when the tack MCP tools (tack_wait, tack_notes, tack_reply, tack_variants) are available and the user says "tack", "check my notes", "review loop", "I left notes", or "watch for feedback", or when a message mentions a Tack note number like "#3".
---

# Tack review loop

The user is looking at their app and pinning notes to elements. Each note is the bug report: it names the element's source location (`file:line:col` of the JSX), its component, the styles the code currently produces, and sometimes **live tweaks**, exact values they dragged into place in the browser. Read the note before asking anything; don't ask them to describe what the note already says.

## Getting the panel onto the page

Tack doesn't need anything installed in the project. When the user starts a loop (`/tack`, "tack loop"):

1. Call `tack_notes`. This starts the local Tack server if it isn't running.
2. If the user has the Tack Chrome extension, the panel is already on their localhost tabs. Skip to the loop.
3. Otherwise load it into their dev tab with Claude in Chrome: find the tab running the dev server (ask for the URL if it isn't obvious), then run this in the page:
   ```js
   await import('http://127.0.0.1:7357/tack.js')
   ```
   It has to run in the page's own context (the javascript tool does that), so it can read React/Vue/Svelte dev info. A reload removes it; load it again if the user says the panel is gone.
4. Tell them in one line: C to comment, click again to widen, hold ⌥ to draw round things, Enter to send.

Source locations come from the framework's dev build at runtime (React, Vue, Svelte), so production builds and plain HTML have no file:line. You still get the selector, text and styles, so find the code by those.

## The loop

1. `tack_wait`, which returns every open note once the user pauses.
2. For each note, `tack_reply` with status `working` and no text, so the marker shows you're on it.
3. Act:
   - **A clear change** (or live tweaks): edit the source at the stamped location, then `tack_reply` with `done` and one line on what changed. Tweaks are exact values: write them into the code, translated into the project's tokens or scale when one matches (16px → `space-4`). Say so if you rounded.
   - **A taste call** ("feels heavy", "try a few"): offer options with `tack_variants` and stop. Don't pick for them.
   - **Unclear**: `tack_reply` with `answered` and one short question.
4. `tack_wait` again. Keep looping until the user says stop.

## Variants

Offer 3 to 6 options that differ in a way the user can see, not 4px apart.

- **`kind: "css"`** for anything CSS can express. Each option is CSS for the note's first target: declarations (`padding: 12px 20px; gap: 8px`) or rules with `&` as the target (`& { gap: 8px } & h2 { font-size: 20px }`). No code edit until a pick.
- **`kind: "code"`** for structure (different markup, copy, layout). Copy `~/playground/tack/src/react.js` next to the component as a temporary file, wrap the element in `<Variants note="<note id>" options={{ A: …, B: … }} />`, then call `tack_variants` with the same option names. After the pick, delete the file and the wrapper.

When a note comes back with **chosen: X**: write that option into the real code (for `code` variants, replace the `<Variants>` with the winning branch and delete the others), then reply `done`.

## Things to get right

- A component used several times (a card in a list) shares one source location. The note's selector and text tell you which instance they marked. Decide whether the change belongs to every instance or just that one (a `featured` prop, a modifier class), and say which in your reply.
- `done` clears the note's live tweaks and variants in the browser, so reply `done` only after the code carries the change; otherwise the page would jump back.
- Replies show up pinned to the element. Keep them to a line or two.
