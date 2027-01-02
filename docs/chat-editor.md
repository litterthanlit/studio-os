# Studio inside a chat

A design opens in the conversation. The person edits it by hand beside the chat, and their agent changes the same design in place.

| Where Studio runs | What it opens | How to start |
| --- | --- | --- |
| On the computer that has the code | A real component from that app, running. Keep turns the edits into a checked change to its source. | `npm run editor:chat -- <app folder>` prints the settings for Claude Desktop |
| Website with the editor alone | The “Send money” sample | Set `STUDIO_EDITOR_ENABLED=1` |
| Website with the editor and hosted runner | Components from the owner's linked GitHub project | Also set `STUDIO_CLOUD_ENABLED=1` and `STUDIO_CLOUD_RUNNER=vercel` |

## Open a linked component

The flags are off by default. Hosted components need the [cloud setup](cloud-hosts.md), the Convex functions and schema for `editorDesigns` and `editorPages`, and the owner's GitHub App installation. Choose a React app whose `dev` script starts Vite or Next.js. The editor [never runs that script](editor-installs.md#the-dev-script). The app needs a public npm v3 lockfile, or one that [pnpm, Yarn or Bun](editor-installs.md#pnpm-yarn-and-bun) wrote. Studio opens exported components in JSX and TSX files. In an npm workspace, choose the app folder, for example `apps/shop`. The lockfile can stay at the repository root.

Sign in as the project owner. On the canvas, select a screen and choose **Edit**, or double-click it. Studio opens the editor over your canvas. On a computer the page fills the window, laid out at least 1440 px wide, and the app’s other pages stand beside it. Press one to open it there. If you have already worked on a page, your saved design opens. **Back to canvas** and browser Back return to the same position and zoom. If you choose a different page, Studio selects its matching picture when you return. New imports and re-syncs of repositories connected through GitHub no longer add editable copies beside the screens. Copies you already have stay.

**Projects** opens your app too. A project’s card shows the page you were on last, in this browser or another one, and opens it. The first time that is your home page. **Canvas** on the card leads to the canvas. To choose from everything, open **All pages and parts** in the page’s menu. **Pages** shows a picture of each captured page, and your version of a page you have edited. Static pages in a Next.js server layout can open. A page that needs a live server to fetch its content can’t open whole. Its card says so, and choosing it lists the parts of it that can. A page that uses Clerk or Convex opens as a visitor who isn’t signed in sees it, without live data, and its card says that first. Search by component name or file path. **Find** searches the whole app when the list is long. You can also follow **Open in Studio** from a connected agent.

The first time, the button that opens your app says what it does. **Opening it runs a private copy of your code. Your GitHub stays as it is.** **What runs** lists the commands, what is copied along and what is left out. That yes counts for the whole project, wherever you sign in. Studio asks again only when the commands, the scripts they run or the folders and files copied along change. Commits to your pages, styles and packages never ask. Neither do changes to Tailwind and PostCSS settings, which run during the build. A link to a page or component opens it under the same yes. If the link suggests values or starts a new design, you see that first.

Opening a page uses the newest code on the repository’s main branch. You don’t have to re-sync the project first. A page you have opened stays on that commit, for you and your agent. When someone pushes to its code, the editor offers **Update**, which puts your edits on the newer code. Play and pictures of your public site still show the last sync.

The canvas doesn’t need a public site. When you open a page that has no picture there, Studio’s server takes one of the page it built, in a browser without network access. In a Vite app that draws all its addresses itself, it also takes one of each page that the app links to, up to nine in all. In other apps only the pages you open get one. These pictures show your code without your edits. Studio replaces one when you open newer code of its page. If you remove a picture, it only comes back when you open that page again.

A Vite app that draws all its addresses itself is one design. A change to a shared header then shows on every page, and **Keep** reviews the changes from all pages together. If its entry file holds the router, and in Next.js, each page is a design of its own. Studio saves the open page before it opens another.

The canvas shows the saved design over the published picture. **Continue editing** opens the same design. **Undo all** clears the Edited label when the active version has no more edits. When one design draws the whole app, the label is on the pages where you saw a change. A change to a shared header shows on the other pages once you open them. If Studio can’t load the saved preview, it warns that the pictures may be out of date. Choose **Retry pictures**.

**Desktop** and **Phone** change the preview width. A size edit also applies at phone width. Use **Original**, or **Before** on a whole page, to compare without losing your edits. The **Words** field accepts up to 2,000 characters. Studio holds a longer paste in **Unsaved words** until you shorten or discard it. Copy it before closing the tab.

**Recent** lists saved designs that have no picture under **Pages**, most recently edited first. If a component has several designs, use the edit times to tell them apart. **Reopen** restores that design’s values and edits without another build. **Components** returns to the list. On a whole page, **All pages and parts** in the page’s menu does. **Back to project** waits for edits to save and takes you to the same project card.

1. Choose a component from **All components**. Studio lists matching exports without running the app. Fill in the values the component asks for. An agent can suggest them, and you see them before anything runs. Studio reads which values to ask for from the code. Lists and objects are written as JSON. Functions are left out.
2. **Open** starts a fresh sandbox. Installation permits the public npm registry and skips install scripts. Studio confirms that networking is blocked before adding application files, running any listed preparation scripts and building the component. Treat the selected app and every listed package as shared with agents authorized for the project. A build can include private content in the resulting bundle. Studio leaves out likely credential files and lists their paths under **What runs**, including `secrets.json`, environment files, private keys and service account files it recognizes by name or content. Samples without real values, such as `.env.example`, stay out without a warning. If bundling fails, check whether a component imports a listed file. Put only the public data it needs in a separate file. Cloud Play keeps its previous filter. The filter can miss secrets in code and other files. With a standalone app at the repository root, every folder in it is in scope. Do not select a project containing secrets.
3. Edit in Studio or ask a connected agent to reopen the same design by ID. Studio stores the design and compressed page together. The sandbox shuts down after the build. Direct edits run in the browser. The agent can resume the saved page and edit it. Only the owner can search the repository, start a build or Keep. Running the same component with the same values goes on with the same design. A project holds 100 designs. When it is full, a new one replaces the oldest component nobody has edited.
4. In Studio, **Keep** rebuilds a copy from the commit you opened and shows the draft patch. A push to other files doesn’t get in its way. If someone pushed to the files you edited, Keep says so. Choose **Open it again** to rebuild the component on the newer code with your edits. If the commands changed, Studio shows them first and waits for **Update**. If an element is gone, Studio lists the affected values by version and capture. Use **Copy values** to save them. **Keep editing** leaves the old design intact. **Open without these edits** drops just the listed changes and keeps the rest, including the remaining values in each capture. If the code or edits change again, review the new list before confirming. Each build counts toward the shared Cloud Play limit. Hosted approval, GitHub writes and publishing are disabled for components.

The owner page backs up pending edits in this browser, scoped to the signed-in user, project and design. With local storage and Web Locks available, reopening a closed tab’s design in this browser profile can recover those edits. Otherwise the backup depends on this tab’s session storage. A reload can restore a valid value even before Enter. Studio applies changes only to the same commit, after authorizing the design again. Older values remain available under **Unsaved values**. The backup clears when the server confirms the edits.

If Studio asks you to sign in, leave the editor open. **Sign in** opens another tab. Use the account that opened the design, then return to the editor. Studio hides the design and unsaved values when a different account signs in. If the connection drops, Studio keeps trying to save. Choose **Retry saving** to try immediately. Keep the tab open until Studio confirms the save. Clearing browser storage can discard unsaved work. The embedded chat depends on its host for storage.

### Which styles can a nested app read outside its folder?

For a nested app with its own lockfile, **What runs** lists each file under **Also copied, for this app**. Studio looks for direct, top-level `readFileSync` calls in the listed `predev` scripts and, for Vite apps, the active Vite config. It can follow literal paths and simple Node path expressions relative to the app or script. It reads no environment values from the host.

Only individually named CSS files from that same commit can be added. The credential filter applies to them too. Studio skips other packages, directory scans, dynamic paths and imported helpers. Check that the list includes the files your scripts need. Studio adds them after network access is off and keeps edits inside the app. A build may fail if it needs a file outside this list.

### Which workspace files are included?

Studio reads the pinned GitHub archive on the server. It checks the root workspace list against the lock and follows dependencies declared by the app and its linked packages. The app's development dependencies are included for tools such as PostCSS. Development dependencies of linked libraries and unrelated siblings stay out. A relative import, tsconfig alias or registry dependency cannot add a folder to this list. Root workspace patterns can use exact folders or a whole path segment such as `packages/*`.

The install uses stripped manifests and a reduced lock with the original package versions, hashes, nested dependencies and workspace links. Neither the app nor the tool install runs package scripts. [How packages arrive](editor-installs.md#an-ordinary-install) covers when npm does the work. Private registries, Git dependencies, arbitrary file links, install-time code generation and other package managers are unsupported. During a workspace build, Studio sends only files in the selected folders to the offline sandbox. Only the chosen app is editable.

Saved installs are off for first testers. Where explicitly enabled, a new build can reuse a [private copy of the installed packages](editor-installs.md) for the same owner and project for up to 24 hours. A different lockfile, selected dependency tree, runtime or install settings requires another install. Packages stay read-only during preparation and build. Preparation scripts get a fresh, writable `node_modules/.cache` on every build, including when storage is disabled. Opening a saved design at its original commit still skips the build entirely.

### How does a big app open?

Some apps bring all of their code along with every page, which is too much to send at once. On the hosted editor, such a page starts with the code its first screen needs. Studio keeps the rest beside the design, up to 6 MB compressed. When the app wants more of it, for example for another screen, the editor fetches that part and hands it to the page. The page can only run code from its own build.

The page also has an address of its own, so the app's router works while you use the app. A link that would load a new page stays where it is. If a part doesn't arrive, Studio says **Studio couldn’t load part of this page** and the rest keeps working.

### What a Next.js component sees

Studio runs the isolated React build with a separately pinned copy of Vite. It reads the root App Router layout or Pages Router `_app` for direct global CSS imports. It handles tsconfig aliases, the app's PostCSS and Tailwind configuration, CSS modules and static layout classes. For the standard Turbopack `*.css` rule, Studio runs the app’s locked `@tailwindcss/turbopack` loader offline. It does not evaluate Next config or run arbitrary loader chains. Middleware, API routes and the Next.js server stay off.

A page is drawn inside its own layouts, so its header and footer are there and can be edited. A layout that waits for the server is left out. Any other component is drawn inside the client components the root layout puts around the page, when their props are plain values. Both run in the same sealed page as the component, with no network. If one fails, can’t be bundled or still holds the component back after a second, Studio draws the component with less around it. An isolated component can still look different if its styles depend on a surrounding page or a signed-in theme.

A page of the app fills a window 900 px tall, or 844 px on the phone width, as it would in a browser. A longer page makes the frame longer. Heights in `vh`, `svh`, `lvh` and `dvh` count from that window too, in the app’s CSS, in a `style` attribute and in styles a library writes as it runs. A part of a page is as tall as what it draws. In a Vite app, any file but the app itself is a part.

Pictures, films and icon sheets from the app’s `public` folder show in Next.js and Vite, wherever the code or a style names them. They travel with the page. When a picture is too large for that, a gray box of the same size keeps its place and the page says so. Files the app reads with `fetch`, symbolic links and pictures from other sites stay out.

- Imported `.js` files in the app and its linked workspace packages can contain JSX. Select a `.jsx` or `.tsx` component to edit.
- Static image imports provide an offline `src` and intrinsic `width` and `height`. `next/image` uses those dimensions. Remote images and the image optimizer are unavailable. `next/link` produces an anchor without navigation. The `next/navigation` hooks use `/`, empty search and route parameters, and an inert router.
- `next/font/local` reads files in the app and included packages. The root layout can declare the fonts or import their bindings directly from a font module. For `next/font/google`, Studio uses offline Fontsource files for Geist, Geist Mono, Inter, Archivo Narrow and Michroma. For other families Studio looks for matching Fontsource packages in the app. When a Google face is unavailable, the preview shows a note and uses the system font without fetching anything. Use literal font options. Missing or out-of-scope local files still stop the build.
- Choose a visible client component and supply its data as props. Studio explains when an async Server Component, server-only import, missing provider (other than Clerk and Convex), failed render or empty result prevents a preview.
- **Keep** writes the change to a copy of the app. For Next.js, a type edit can update an existing inline value, a component's own CSS module rule, or a new inline style. This avoids changing shared global selectors or generating a utility that the app's Tailwind configuration would omit.

## Try it on your own app

1. Run `npm run editor:chat -- <app folder>` in this repository. The folder is the one with the app’s `package.json`.
2. Paste what it prints into Claude Desktop’s config (Settings, Developer, Edit Config) and restart Claude.
3. Ask Claude to open one of your components in Studio.

There is no sign-in, website or database. Designs are kept in `~/.studio-os`. The component runs in a frame with no network. Opening one runs the app’s own Vite config and plugins, as `npm run build` would, so point it only at code you trust.

## The round

1. The agent calls `open_design_editor`. The chat shows a card with the live design and one button. Claude can open the full editor beside the conversation without a click.
2. The person drags, types or picks a color. The screen changes first. The edit is saved when the pointer lifts.
3. The panel tells the agent what is selected and what changed, with the revision. It replaces its earlier note, so the chat does not fill up.
4. The agent calls `edit_open_design`. The open panel picks the edit up, eases into it and shows the agent’s note. One undo takes it back.
5. In the local editor, the person presses **Keep**. Studio works out the exact change, builds a copy of the app with it and compares the two. **Approve** and **Write to my files** are separate presses, and the agent hears about each. Nothing in the project changes before the last one, and only if the files still say what they said at Keep.

The controls, sizes and where their code lives are in [Editor look for UI work](editor-look.md).

## What else changes?

Select a part that belongs to a shared component to see where else Studio found it in the app’s imports. Reading the list runs no app code. On the hosted editor, review the number of builds and give permission before Studio draws those places. A before-and-after picture follows your edit for each place it can draw.

- **Only here** or **Everywhere** decides where the edit goes. An edit you already made moves with the choice, as one step to undo. For **Only here**, a component that takes no `style` is taught to, so two files can change.
- Each picture says which version it is: your saved code, your edit that isn't saved yet, or a build of the changed code.
- **Keep** rebuilds the change in a copy. The review distinguishes a match, a different result, an unchanged screen and a screen Studio couldn’t check. A hidden word or one beyond the first 1,500 scanned elements can remain unchecked. Check the exact file changes. On the hosted editor, copy the draft for your coding agent. GitHub stays unchanged.
- **Write to my files** writes one approved change, reads the places again from disk and says whether they match. **Undo this change** puts every file back in one step. It refuses when someone has edited one of those files since. If the files are back but the preview is out of date, choose **Retry preview**. This only reopens the screen.

| Studio says so when | What you see |
| --- | --- |
| A screen loads its data on a server | The piece of that screen that holds the shared component, if it can run on its own. Otherwise the screen is named under **Not checked**. |
| A layout uses the component | On the owner's Studio page, every page inside that layout, drawn with it. Beside a chat, or when the layout waits for the server, those pages are listed under **Not checked** |
| A loading or error screen uses the component | Its name and the reason, under **Not checked** |
| There are more than 12 places (4 on the hosted page) | The rest by name, under **Not checked** |
| A name can only be known while the app runs, such as `components[kind]` | Nothing. This is a gap. |

It compares size, position, words and styles at one width. A screen can arrive in steps or show one example after another, so Studio looks for up to five seconds and reports only what differed the whole time. On a screen that never stands still, it leaves positions out. It doesn't compare other widths, other themes, hover, or anything behind a click or a sign-in. The places are components drawn on their own. They aren't your signed-in screens with real data.

On the hosted page every picture is a private build and counts toward the owner's 20 an hour, so Studio lists the places and draws them when the owner asks. It stays a draft there. Approve, Write and Undo need the local editor.

The parts: [who uses what](../lib/editor/source/places.ts), [what a component accepts](../lib/editor/source/accept.ts), [what is different](../lib/editor/differences.ts) and [the panel](../prototypes/matter-editor/WhatElse.jsx). `npm run proof:editor-places` checks the reading. `npm run test:editor:reach` goes through the whole journey, including a shared edit that misses one screen and has to be caught.

## Groups in the layers list

A real component opens with a list of its layers. Press **Group this** and Studio asks the agent, in the chat, for named groups inside the selected layer. Each suggestion is outlined on the component. The person can rename it, leave a layer out, accept it or dismiss it. They can also hold ⌘ or Ctrl, click layers and press ⌘G. ⇧⌘G ungroups and L shows or hides the list.

- **A group only tidies the list.** It is saved with the design. Nothing that draws the component or writes code reads it, so the look, the layout and the source stay the same.
- **The agent can only suggest.** Its `group` operation adds a suggestion, and only the person accepts one.
- **Layers in a group sit side by side in the code.** They share a parent, there are at least two, and a layer is in one group at a time.
- **Groups follow the code.** When the source changes, a group keeps the layers that are still there. If fewer than two are left, the person is told that it is gone.
- **Some chats can’t pass on a request from the panel.** The list then shows the words to copy into the chat.

The sample design has no layers list. Wrapping layers in a real element in the source is not built.

## Tools

| Tool | Who calls it | What it does |
| --- | --- | --- |
| `open_design_editor` | Agent | Resumes a hosted design by `designId` or a unique match. If several match, use the selected Studio link. Use `fresh` to start over. The only tool with a page, because a chat opens a new view for each call to a tool that has one. |
| `read_open_design` | Agent | Selection, pins, part ids, current values and revision. Some chats drop the panel’s notes, so an agent must be able to ask. |
| `edit_open_design` | Agent | Changes named properties, words or layout, adds a version, or suggests a group of layers. Returns the values that are now on screen. |
| `app_sync_design` | Panel only | Saves hand edits and picks up the agent’s. |
| `find_component` | Agent | Searches the local app. Hosted search checks the most recent shared component and links to the owner’s private search. |
| `app_load_design` | Panel only | Sends the running component in pieces, because Claude [drops a reply of more than about 150,000 characters](https://claude.com/docs/connectors/building/mcp-apps/troubleshooting.md). Also sends the code a big app [asks for later](#how-does-a-big-app-open). |
| `app_keep_design` | Panel only, local only | Keep, Approve, Write and Undo, and the other places a change reaches. It needs a key that only the panel is given, so an agent can’t approve even in a chat app that shows it this tool. |

## Rules

- **The person wins.** The server remembers when each property was last set by hand. If that was after the revision the agent read, the person’s value stays and the result names it in `keptHandEdits`. The rest of the agent’s edit still lands.
- **Nothing moves under a hand.** No request leaves during a drag. An agent edit that arrives then waits for the pointer to lift.
- **A lost connection loses no work.** The edit stays on screen, the panel says it is not saved, and it retries. Closing the panel before it reconnects does lose that edit.
- **Typed sample values stay on the device.** They are not saved or sent to the agent.
- **The code can’t be moved by an edit.** Which files are open and what is in them comes from the server. Neither the panel nor the agent can change that.
- **Saved work follows the code.** When the source changed, edits go back on the parts that are still there. The person is told about the rest.
- **The component is treated as a stranger.** It runs other people’s code, so every message from its frame is checked for shape and size.
- **The component can’t send anything out.** Its frame has no network, and the page around it refuses to let the frame go to another address. WebRTC, which no content policy covers, is taken away before any of its code runs. The build only supplies scripts, styles and attributes. Studio writes the page itself, outside the sandbox, and puts each script in a function of its own after a parser has checked that it can’t leave it. Only those scripts can start, so a component that writes its own `<script>` or `onclick=""` into the page won't run those here. See `lib/editor/lock.ts`.
- **One small way out is left.** Chrome looks up and connects to the host named in `<link rel="preconnect">` or `rel="dns-prefetch"`, whatever a page’s policy says. Hostile code could spell a little data into a host name. No request follows, but don’t open code you don’t trust.
- **A typed number shows as you type.** `40` and `40px` both work. Escape goes back. Another unit is ignored.
- **Styles are checked.** The agent can set known properties to numbers, colors and listed words. Anything else is refused with a reason.

The panel is one page with nothing to fetch, so it does not need a chat to allow other sites. It is about 1.9 MB, 0.6 MB compressed. After changing the editor, run `npm run build:mcp-app` and commit the result.

The panel asks for changes every 1.5 seconds for two minutes after the person leaves it to write, every 4 seconds while they edit, and every 15 seconds when it is idle. It stops when hidden. These calls have their own hourly limit, so they cannot use up the agent’s.

## What has been tested

`npm run smoke:app` opens a connected project in the built app, searches, edits a component, tests a failed save and retries, then reopens the edit at phone width. It also goes from a screen on the canvas to its page in the editor and back, and checks that links and newer code still ask before anything runs. A second signed-in account is refused for both the project and the saved design. The test uses local Convex accounts and storage, a fixture repository and a local build in place of GitHub and the hosted sandbox.

`npm run test:editor:hosted` exercises the owner link, permissions, sandbox setup, live edits, Keep, a phone-sized reload, conflicting changes, components that need values, reopening on newer code and a component that tries to leave its frame. Chromium and Vite run locally with simulated accounts, chat, GitHub, Convex storage and the sandbox provider. A hosted run with real credentials is still required.

For just the recovery journey, run `npm run test:editor:recovery`. After `npx playwright install --with-deps firefox webkit`, run it again with `-- firefox` and `-- webkit`. It injects failures at the owner HTTP endpoint, sandbox build, branch check and frame handshake. The separate Chromium leak test requires its unprotected control to reach a local UDP listener. A blocked control is inconclusive. See the [editor benchmark](editor-performance.md) for measurements and reproduction steps.

That suite includes `npm run test:editor:next`. The [standalone starter](../scripts/editor/fresh-next) comes from `create-next-app@16.5.3 --yes --use-npm` with its generated npm v3 lock and `eslint.config.mjs`. The test removes the layout’s `.fixture` suffix so its generated Next types stay out of Studio’s type check. It verifies Tailwind layout, Geist glyphs, a live heading edit, reload before Keep, and the precise one-line TSX diff. The benchmark also runs a copy with `lucide-react` and `clsx` that renders an icon and checks its class names.

The [workspace fixture](../scripts/editor/next-workspace) has a Next.js app, two linked packages and an unrelated sibling. It installs the filtered lock and editor tools, runs the packed builder, checks the font Chromium used for the title, selects it, types a size and verifies both the exact CSS module patch and the rebuilt component. It also checks server refusals, empty and failed renders, local fonts and static assets. The test adapter is only for trusted fixtures. It checks the sequence of sandbox operations locally and does not provide a VM.

`npm run proof:editor-session` runs the saving rules on the real Convex functions in memory. `npm run test:editor` runs the full round in Chromium, inside a sandbox with no network that follows the published MCP Apps rules. It then opens a real component through the local server, started the way a desktop app starts it, and goes from the agent’s search to the written file, a restart, and code that changed in between. It also suggests, renames, accepts, dismisses and makes groups, and checks that the source file did not change. Set `STUDIO_MCP_URL`, `STUDIO_MCP_TOKEN` and `STUDIO_MCP_PROJECT` to run the same round against a running copy of Studio. `npm run demo:editor` writes the simulated chat as one file to try by hand.

**None of this is Claude or ChatGPT.** Check these in a real chat. The local server is enough for Claude Desktop:

- The component draws inside the panel. It is a frame inside a frame with its page written into it. Claude’s documentation covers [framing other sites](https://claude.com/docs/connectors/building/mcp-apps/embedded-sites.md), not this. If it is blocked the editor says so.
- Claude opens the panel by itself, and the page is not too large for it.
- The panel’s notes reach the agent. ChatGPT has an [open report](https://community.openai.com/t/1379700) of dropping them.
- An edit arrives in the open view while the agent is still answering.
- The editor works in Safari and in the phone apps.
- Downloads do nothing in a sandbox. The editor still shows its download buttons there.
- Codex may show no panel. The tools still answer in text.
