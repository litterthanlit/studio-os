# Instrument

Turns an app you already have into something you play. The app runs as it always does. Under it sits one row of words. Take one and move your hand, and the app changes while you move.

It works with apps built with Vite. It finds numbers and colors in scripts, GLSL and styles, and it knows nothing about any one app.

```bash
npm run instrument -- discover ../my-app
```

```bash
npm run instrument -- check ../my-app
```

```bash
npm run instrument -- play ../my-app
```

`discover` tries every number and writes what each one does into the app's `.studio-os` folder. It also drafts a first set of words. An agent makes a better one with [GUIDE.md](GUIDE.md). `check` proves that each word does something at both ends. `play` opens the app.

## Playing

| Do this | And |
| --- | --- |
| Drag a word | It follows your hand. Past the ends it gives way more slowly. Hold Shift to go slowly. |
| Double-click a word | It goes back to the way the code has it. |
| Hold Alt and move over the app | The two words that matter most in that place follow your hand. |
| Hold **Wander** | Everything drifts. Let go to catch what you like. |
| **+** | A copy of this version to take somewhere else. Delete removes one. |
| Hold the first picture | The app as it was, for as long as you hold. |
| Cmd Z, Shift Cmd Z | One step back, one step forward. A whole drag is one step. |
| **Keep** | The numbers go into your code. Nothing else in the files changes. |

Words that do nothing where the pointer is grow quiet. With the keyboard, a word is a slider: arrows, Shift and arrows, Home, End and Delete.

## How it works

| Part | What it does |
| --- | --- |
| [`lift.ts`](src/lift.ts), [`glsl.ts`](src/glsl.ts) | Rewrites a module on its way to the browser so that its numbers are read from a table. The file on disk is not touched. |
| [`page/runtime.ts`](src/page/runtime.ts) | Runs in the app's page. Puts new numbers into the next frame and keeps a motion where it was when its speed changes. |
| [`discover.ts`](src/discover.ts) | Holds the app still, tries each number and measures the picture. |
| [`deck/`](src/deck/main.ts) | The row of words, the versions and undo. |
| [`keep.ts`](src/keep.ts) | Writes a version into the files, or changes nothing. |

What the two sides say to each other is in [CONTRACT.md](CONTRACT.md). A cloud preview needs the same and nothing more.

A number reaches the running app in one of three ways. `live` means that the code reads it in every frame. `owner` means that an object took a copy when it was made, so the copy is changed as well. `replay` means that a function has to build something again, which is offered only after running it again left no trace.

## What it can't do yet

- It works with Vite only.
- A number the app reads once and copies into something Studio can't follow stays out. `discover` lists each one with the reason.
- Code outside the app's folder is left alone, because other apps may use it.
- Counts that decide how much memory is set aside, such as the number of particles, usually need a restart, so they are not offered.
- An app that moves a fixed step with every frame can't be held still. Its numbers are judged by longer runs, and functions are not run again in it.
- An object that worked something out from a number, such as a camera's matrix, follows through its own `update…()` methods. One without such a method can show a part that is out of date.
- After **Keep** the middle of every word is the new code. Reload the page and the versions from before are gone, because they were measured from the old middle.
- Sound and anything that happens only after a click is not tried, unless `--press` reaches it.

`measure` prints the frame rate and the time from hand to frame. Run it on the computer you play on.

Run `npm run proof:instrument` after a change here.
