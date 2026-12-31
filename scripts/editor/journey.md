# Editor journey

Use Node 22, a clean npm install and Chromium. Set `PUPPETEER_EXECUTABLE_PATH` to an installed Chromium or install Playwright Chromium.

- `npm run test:editor:journey` runs the short CI gate. It writes and undoes a change in a disposable local checkout, then tests the hosted editor with the bundled checkout fixture and injected failures.
- `npm run test:editor:journey -- --apps` runs the local file test and six public source checkouts. Pass repository names such as `-- nkitch turborepo` for individual cases. Git fetches the exact objects in `journey-apps.ts`. Set `STUDIO_JOURNEY_REPOS` to a directory of existing clones named after each repo to use local Git objects.
- Run the public cases on a disposable machine without credentials. They install pinned npm packages with lifecycle scripts disabled and execute real build tooling. The local adapter emulates sandbox operations and network policy. It provides no VM isolation. The short CI gate never fetches external repos.

## What counts as a pass

The hosted test unpacks source, builds and photographs a sealed component locally, imports the screen into an in-memory Convex project, then clicks the production canvas Edit action with that picture selected. It checks the part ID, one persisted edit, a single-line Keep patch in the expected file, the computed style of the rebuilt result, a changed source pin, the same element after reopening, and one saved reset after double Undo all. The negative cases interrupt catalog loading, sandbox startup, saving, reopening, Keep and GitHub source access. A separate local browser test checks actual file bytes and request counts through Write, a lost rebuild, reload, Undo and a two-tab handoff.

The public cases use the same edit, offline close, recovery, reload, double Keep, new source and double Undo assertions. The extra transport faults run on the short fixture. The app smoke suite covers selection on the full canvas. The hosted recovery and reopen suites cover branch movement during Keep, changed elements, sign-in expiry and competing revisions.

## Scope of the public cases

| Repository | What is exercised |
| --- | --- |
| imrajeevnayan/weather-forecast-application | Vite and Tailwind, home heading. No weather service calls. |
| Kitchvx/nkitch | Next About server page. Assert the shared layout's footer is rendered. |
| DevAdeelAhmad/simple-portfolio | Next home page, target the page heading inside main. |
| djvelimir/demo-spa-react-vite | Vite AboutView via component handoff. Its hash route is outside Studio's page map. |
| vercel/turborepo | Use the examples/with-npm workspace tree as the repository root and apps/web as the app. Next, global CSS, CSS modules and shared UI. |
| DevStuffzz/React-Weather-App | Vite Dashboard via Studio's inferred /Dashboard path. The running site uses hash routing. |

This covers the editor-facing import boundary. GitHub App installation, production sign-in, a deployment crawl, live Vercel execution, external APIs and GitHub writes are outside this test. Hosted Keep creates a draft. The test applies its edits in memory and simulates a separate source change during the edit. Hosted Undo all clears the design overrides. Only the local file test writes code. Its Undo receipt lasts for the running local server. Offline recovery requires the same browser profile, available storage and Web Locks. Browser storage clearing, an OS crash before a change is recorded, or a local server restart cannot be recovered by this gate.
