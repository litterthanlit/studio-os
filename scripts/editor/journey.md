# Editor journey

Use Node 22, a clean npm install and Chromium. Set `PUPPETEER_EXECUTABLE_PATH` to an installed Chromium or install Playwright Chromium.

- `npm run test:editor:journey` runs the short CI gate. It writes and undoes a change in a disposable local checkout, then tests the hosted editor with the bundled checkout fixture and injected failures.
- On Debian, run `scripts/editor/journey-linux.sh --apps` as an unprivileged user with Chromium, bubblewrap and unprivileged namespaces available. This runs the six public projects. The wrapper gives each build and Chromium separate temporary filesystems, clean environments and isolated loopback networks. Only the test harness needs GitHub and npm access. Pass repository names such as `scripts/editor/journey-linux.sh nkitch turborepo` for individual cases.
- Run the public cases on a disposable machine without credentials. Git fetches the exact objects in `journey-apps.ts`. Set `STUDIO_JOURNEY_REPOS` to a directory of existing clones named after each repo to use local Git objects. The tests install pinned npm packages with lifecycle scripts disabled and execute real build tooling. The direct `npm run test:editor:journey -- --apps` command includes the local file test and lacks the Linux wrapper’s isolation. Its SDK and firewall are simulated. The short CI gate never fetches external repos.

The short gate also imports two projects for different owners. It advances the test clock five minutes and checks that both cleanup jobs finish and each owner still sees only their own project. The public cases run in real time. Each gets a new owner and GitHub installation in the same in-memory database so earlier cleanup jobs can finish while later projects are open.

## What counts as a pass

The hosted test passes a pinned archive through Studio’s file selector and analyzer, then runs the project import and canvas save against the actual Convex functions in memory. It checks the stored source revision and discovered routes. For mapped pages it builds and photographs a sealed component locally and clicks the production canvas Edit action with that picture selected. It checks the part ID, one persisted edit, a single-line Keep patch in the expected file, the computed style of the rebuilt result, a changed source pin, the same element after reopening, and one saved reset after double Undo all. A separate `git apply` on a disposable file must change only the selected source line and reproduce the exact bytes that Studio rebuilt. Reversing the patch must restore the original bytes. The negative cases interrupt catalog loading, sandbox startup, saving, reopening, Keep and GitHub source access. A separate local browser test checks actual file bytes and request counts through Write, a lost rebuild, reload, Undo and a two-tab handoff.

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

The test supplies an owner identity and a simulated personal installation for each repo. It uses the editor’s scoped snapshot as its input file tree. GitHub App installation, production sign-in, a deployment crawl, live Vercel execution, external APIs and GitHub writes are outside this test. Hosted Keep creates a draft. The test simulates a separate source change during the edit and re-syncs the new revision through the repository bootstrap mutation. Hosted Undo all clears the design overrides. The local file test also exercises Studio’s own Write and Undo operations on disk. Its Undo receipt lasts for the running local server. Offline recovery requires the same browser profile, available storage and Web Locks. Browser storage clearing, an OS crash before a change is recorded, or a local server restart cannot be recovered by this gate.
