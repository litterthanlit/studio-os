# Studio OS Play · Full inspector prototype

Open Studio-Full-Editor.html in your browser. The demo is self-contained and works offline. On a phone, use a browser that runs JavaScript. Some file preview apps show only a blank page.

## Start with a task

The default screen opens on Recipient in Layout, with reading order, columns and gap. Style has the few controls people reach for first. Choose **All properties** there for size, padding per side, fills, borders, effects, states and entrance motion. The panel remembers that choice. Click Recipient label for typography and content. Motion has the press and spring controls. Try dragging Recipient above Amount, then switch to Phone. Interact lets you type a new amount or choose a recipient. Switch back to Edit and undo your layout change. The form keeps what you typed.

Open the Matter menu and choose **Try an agent request**. Each sample opens the control that fits the request. You can also use the following query strings on a served copy.

- `/?intent=layout&focus=person` opens the full layout editor on the recipient block.
- `/?intent=style&focus=wallet` opens the balance card's appearance controls.
- `/?intent=motion&focus=send` opens the send button's press and spring controls.

The prototype accepts `card`, `wallet`, `activity`, `amount`, `person` and `send` as focus targets. You can add `&view=phone` or `&view=desktop` to choose a starting size. These parameters only set the initial selection. They never apply edits.

## Edit your own component

`npm run editor:open -- <app folder> <component file> [export]`, from the root of this repository, opens a React component from an app on this computer in the same editor. It prints an address to open. Try `npm run editor:open -- . components/marketing-collab/dark-cards.tsx`.

The app's own Vite, plugins and styles build the component. An app without Vite, such as a Next one, uses Studio's. The component runs in a sandboxed frame with no network. Click a part to select it. A shared component is selected where it is used first, and **Everywhere** changes the code all of them share. **What else changes?** shows the other places before and after. See [the guide](../../docs/chat-editor.md#what-else-changes). Edits are drawn over the running component, and nothing is written while you work.

1. **Keep** works out the change to the source and builds a copy of the app with it. It compares every edited value with what you made, and shows the diff, what changed and what it couldn't write.
2. **Approve** records a yes to exactly that change. No file changes.
3. **Write to my files** writes the approved change, and only if those files still say what they said when you kept it.

No draft pull request is opened from here. The change has the shape a cloud session already checks and publishes, but that step isn't connected and cloud stays off.

Edits land in the class list, the element's own style, or a CSS rule that only this element uses. The editor says so when it can't write one: words that come from data, a class that a condition chooses, and classes put together while the app runs. A change to one row of a list needs your agent, because the code draws every row from the same line. Hover and pressed looks are written but not compared with the built copy. A component that needs data takes `--props` or an `--example` file. An app with a setup step, such as generated styles, needs that step run first.

The engine is in `lib/editor`. `npm run proof:editor-code` runs the whole trip on two small apps.

To use the same editor inside Claude Desktop, with Claude editing beside you, run `npm run editor:chat -- <app folder>`. [Studio inside a chat](../../docs/chat-editor.md) has the rest.

Add `--save page.html` to get one page that works without a server. It holds the source of the files it draws, so share it only with people who may read them. Its Keep gives the change as a patch to copy, and says that nothing was built to check it.

## Resize recent transfers

In Edit, select a transfer row or its avatar. **All 2** links both copies of that part. A dashed outline identifies the other copy. Choose **Only this one** to change a specific transfer. The two selectors use separate source IDs for rows and avatars and a stable transfer ID for individual edits. These IDs are set at the two rendering sites in this example.

Drag the bottom handle vertically for size, the left handle horizontally for padding, or the upper-right dot horizontally for corner radius. Tab to a handle and use the arrow keys, Shift + arrow for four pixels, Home or End. You can also type a number in the inspector and press Enter. One drag makes one undo step. Choose **Recent transfers** in the inspector to return to the layout controls.

**Keep** saves a local source draft. A linked resize writes one CSS rule. An individual resize adds the record ID to its selector, so moving a row also moves its edit. **View CSS** and **Download CSS** show the result. The sample does not write to GitHub.

## Canvas

Two-finger scroll pans. Pinch, or hold Ctrl or ⌘ and scroll, to zoom at the cursor. Press 0 to fit. While you resize something the top of the screen stays still, so the handle stays under your pointer. The view makes room afterwards if the screen no longer fits.

Below 820 px wide, such as a chat side panel, the panel stays beside the screen with icon-only toolbars. Below 980 px the layers list and the inspector take turns, so the component is never hidden between them. Below 560 px it becomes a bottom sheet. The editor measures its own container, not the window.

## What moves

Drag blocks on the screen or in the inspector. On touchscreens, use the grip in the inspector. The arrow buttons and Alt + Up or Down also work. Release outside the screen and list, or press Escape, to cancel. The send action always follows the other blocks.

The screen renders elements in reading order. Desktop can split that order into two columns, while phone stacks it. The prototype renders 390 px and 816 px checks in the browser. It looks for block overlap, overflow and clipped amounts. A detected problem blocks Keep. This covers the sample layout and values currently on screen. It cannot certify every screen width, content state, or accessibility requirement.

Hold Original to see the starting layout. Capture a named version or duplicate it to create a different direction. Keep opens the before and after review. The code preview shows the sample layout configuration and changed styles. It is not a patch for an existing repository.

All work stays in browser storage when available. Use fictional information. Matter → Restart prototype clears the saved demo. Agent requests, payments, approvals and GitHub publishing are simulated. No live agent, remote service, bank or private repository is connected.

## Source and checks

Use Node.js 22 or later. Run `npm ci` at Studio OS repository root, then `npm run build` in this folder to rebuild the offline file. Run `npm run dev` to rebuild and serve it on port 3000. You can use `PORT=3172 npm run dev` to serve the URL expected by the tests.

Run `npx playwright install chromium webkit` in a development environment with the browsers' system libraries installed. Run `node qa-full.mjs` and `node qa-full.mjs webkit` to test the full inspector. Run `npm run test:linked` for the offline linked-edit checks in Chromium. Run `node linked-parts.mjs webkit` after building for WebKit. With the server running on port 3172, run `node arrangements.mjs` and `node arrangements.mjs webkit` to check all 24 reading orders at both widths. Run `node layout-test.mjs chrome` and `node layout-test.mjs mobile` for direct manipulation and recovery. The mobile Chromium test uses touch input. Run `node verify.mjs chrome` and `node verify.mjs mobile` for the wider editing flow.

See licenses/ for React, React DOM, Geist and Lucide.
