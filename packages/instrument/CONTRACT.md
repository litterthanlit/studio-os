# The runtime contract

This is what an app's page and its controls agree on. It is the same for an app on the builder's computer and for one in a cloud preview. Protocol version 1. The types are in [`src/protocol.ts`](src/protocol.ts).

## Who does what

| Part | Runs | Does | Must not |
| --- | --- | --- | --- |
| **Page runtime** | In the app's page, before the app's first script | Holds every changeable number and puts new ones into the next frame | Reach the network, or know which app it is in |
| **Controls** | In the page around the app | Turns a hand into numbers, keeps versions and undo | Touch the app's document |
| **Host** | Wherever the source is | Serves the app through the adapter, and writes a kept version | Take part in a drag |

A drag never leaves the browser. The host hears about a version once, when the builder keeps it. That is the reason a cloud preview can feel the same as a local one.

## What the host must provide

1. **The app's own code, running in the builder's browser.** A stream of pictures from a remote browser cannot do this. Each change would cost a round trip and a render on a machine without the builder's graphics card.
2. **The page adapter.** Pass the app's modules through `lift` and put the runtime before the first script in the page. With Vite this is the plugin in [`src/vite.ts`](src/vite.ts). It works in `vite` and in `vite build`, so a cloud host can serve static files and needs no open port to a dev server.
3. **A key.** A random value the host gives to both sides for one session.
4. **Keep.** A request with the kept values. See below. A host that cannot write may leave it out. The controls then hand the values to the page around them as a `keep` message.

### Isolation in the cloud

The app may sit in `<iframe sandbox="allow-scripts">` on an origin of its own. The runtime uses no storage, cookies or shared origin. Files need `Access-Control-Allow-Origin: *`, because a sandboxed page has no origin. Serve it with a `Content-Security-Policy` that allows only its own files, so the app cannot call out. `npm run proof:instrument` runs the controls against a page like that.

## Opening the line

1. The runtime posts `{ studio: "here", protocol: 1 }` to its parent window.
2. The controls check that it came from their frame, then post `{ studio: "open", key }` with one end of a `MessageChannel`.
3. The runtime checks the sender and the key, takes the port and answers `ready` with the numbers it knows. Files that load later add to that list and it says `ready` again.

A page that reloads starts at step 1. The controls then send everything on screen again.

## Messages

| To the page | Meaning |
| --- | --- |
| `set { seq, changes: [slot, value][] }` | Show these from the next frame on. Later values replace earlier ones that were not drawn yet. |
| `probe { seq, group }` | Draw once with these values and put them back, inside one frame, to learn where they matter. |
| `picture { seq, width }` | A small picture of the artwork. |
| `hand { on }` | While Alt is down, the pointer belongs to the controls and the app does not see it. |

| From the page | Meaning |
| --- | --- |
| `ready { protocol, slots }` | The line is open and these numbers can change. |
| `frame { seq, at }` | A frame with those values has been drawn. `at` is in milliseconds since 1970, on the page's clock. |
| `probed { seq, width, map, ms }` | How much each spot moved, from 0 to 1. `map` is null when the same moment does not draw the same picture twice. |
| `picture { seq, picture }` | An `ImageBitmap`, or null. |
| `pointer`, `key` | Only the pointer's place, Alt and undo. Nothing typed is ever sent. |
| `problem { message }` | The app threw. It keeps running. |

An unknown slot, a value of another type and a number that is not finite are ignored.

## Keep

`POST` with the header `x-studio-key` and `{ "values": { "<cell id>": number | string } }`. The host:

1. Reads the source again and finds each cell by its id. An id is the file, the function, the nearest name and a count, so edits elsewhere do not move it.
2. Refuses if any of those numbers is not the one the page started from.
3. Writes only the characters of the changed numbers, then reads the result back and checks that every cell says what was on screen.
4. Changes all the files or none.

It answers `{ ok: true, lines: [{ file, line, was, now }] }` or `{ ok: false, why }`.

### With the cloud sessions in PR 208

`editsNow` returns `{ file, start, end, was, text }` against exact source. That maps onto `CloudEdit { path, find, replace }`: widen `was` with the characters around it until it occurs once in the file, and widen `text` by the same characters. The session keeps its revision, its approval and its check that rebuilds the result. Its picture for each change is not used while playing.

| Cloud session provides | This provides |
| --- | --- |
| Source at a pinned commit, sign-in, consent, limits, the sandbox that builds | The adapter that sandbox runs once per revision |
| A place to serve the built files, on their own origin | The page runtime and the controls |
| Revisions, approval, a clean rebuild | The exact edits for a kept version |
