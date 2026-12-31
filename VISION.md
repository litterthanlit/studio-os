# Studio OS · The vision

**Build software visually. Your app is like an instrument, and Studio is the designer’s best friend.**

- **Build software visually.** You change the running app by eye and by hand. The version you approve ends up in its code.
- **Your app is like an instrument.** Touch something and it responds under your hand. Discover what you want to build by playing with it. When it feels right, it’s already real.
- **Studio is the designer’s best friend.** It works with the agent you already use. It keeps your hand edits safe, remembers why you chose something and stays quiet until you need it.

Studio OS is for designers who build. Sometimes you know exactly what you want to change. Other times you only know that a screen feels crowded, a button feels weightless or a piece of art feels too predictable. You should be able to put your hands on the running software and find out what you mean.

This is the experience we’re building toward. See the [README](README.md) for what works today and [AGENTS.md](AGENTS.md) for what to build next.

## One afternoon in Studio

You’re working on the checkout of an app you’re building, in a conversation with your coding agent.

> This page feels crowded. I want it calmer, without hiding anything people need.

Studio opens alongside the conversation. The right project is already selected. You recognize your own checkout, running. You can scroll it and type in the form while your agent thinks.

Your agent brings back three ideas. In one, the order summary folds into a single line. In another, the borders go and each section gets more room. In the third, the form shows one step at a time. You fill in each one to feel the difference.

You pick the extra room. Studio offers **Row spacing**, **Section gap** and **Button roundness**. You open the rows up until the total slips off the screen, then bring them back a little. You round the Pay button. The page stops competing for your attention.

That’s the calm you wanted. You couldn’t have described it ten minutes ago.

You capture it, pull a copy aside and circle the order summary.

> Use the single line from the first idea here. Leave my spacing alone.

You keep tuning. The next version arrives beside yours. You fill in the same form in both, at phone width and then on a laptop. You keep the quieter one. Studio shows that sign-up and settings share the button you rounded, and you choose “only here”. It shows what will change in the source and lets you check the result in a fresh run.

Tomorrow you open the project from another device. The work, the alternatives and the reason you chose this one are there.

## The running app is the center

Opus’s test is whether one person can lose themselves in one idea. Give the app the whole view when that helps. Let someone scroll a page, type in a form, press a button, follow a mobile flow or steer a simulation. Make it obvious when the next gesture will interact with the app, tune a value or move the view.

The canvas is where you spread work out. Pull back to compare two layouts at several widths, trace a checkout across screens or put ten versions of an animation side by side. Step back into any version and keep working. Moving between those views should feel like changing your distance from the same thing.

That requires continuously running previews connected to source. A still is useful for marking a detail or recording an approval. You need the running version to judge how a spring settles or how a page responds to a thumb.

## Every project gets its own instrument

Neon’s Ableton Live analogy sets the bar. A small movement should produce a perceptible response under your hand. The controls should make sense for the particular thing you touched.

| What you’re exploring | What Studio might offer |
| --- | --- |
| A Button in one world of litt.md | Material, press depth and spring return, with a choice between this use and the shared component |
| A field in Data Art | Turbulence, particle density, gravity, colour diffusion, cursor attraction and motion decay |
| A transition in Wavr | Shape, timing, easing and the path between states |
| A screen in Vyo or a repo Studio has never seen | A few controls derived from that project’s structure, visual language and behaviour |

Studio should earn each control by finding what drives the effect in the project. Let AI propose meaningful names, ranges and combinations. Test them against the running result. One **Softness** control might change three values together. The designer can open it up, see what it changes and adjust each part. The same discovery process should work on a repo we’ve never seen.

Aim for **60 fps while playing**. Update supported styles, props and shader values on the device. Keep the application warm. Measure the time from moving a finger to seeing the change. A new direction can take thought. A drag should never wait for an agent, an install or a server round trip.

## What the interface should feel like

Opening a project should feel as easy as starting work on a new Mac. Show the work first. Reveal depth as the person reaches for it.

- Borrow Figma’s freedom to arrange things and Framer’s immediacy when trying a real page.
- Borrow TouchDesigner’s invitation to experiment and Photoshop’s precision when the last detail matters.
- Borrow Linear’s speed and ChatGPT’s ease of moving from a conversation to an action.

Use Ableton as the deciding test. Can you keep playing while you think? If you have to stop, find a file, explain a value to an agent and wait for a render, we’ve broken the rhythm.

## Explore freely and keep the original

Branch from any moment. Draw over a running screen. Borrow the typography of A, the composition of B and the motion of C. See the combination before committing to it. Undo one change without losing the others. Revisit the path that led here.

For motion, a colour palette and a set of slider values may be only half the idea. Aim to preserve the camera, time, seed and input needed to replay a moment. When exact replay is impossible, keep a visual record and say which parts will restart.

## Bring your own agents

Start in ChatGPT, Claude, Antigravity or Studio itself. Once connected, a visual request should bring up the right work with no local session, terminal, branch management or copying context between chats. Reuse an open view. Stay quiet for unrelated tasks. Ask when two apps fit or when someone needs to grant access. Respect dismissal.

Cloud access is part of the first useful experience. A local Mac app should offer the same direct interaction for work that belongs on the designer’s machine.

Eventually, several agents can work beside you. Opus explores an art direction, Astra tries an interaction and Neon checks feasibility. **Hypher can coordinate the agents. Studio gives them a shared visual workspace.** Each sees the authorized selection, notes, versions and revisions. Each contribution has an author and a starting point. A late result becomes an alternative and leaves your latest hand edit intact.

One designer and one agent should already have a complete experience. Adding collaborators should never make that first session harder.

## Remember why

You kept the dense table because the team compares twenty rows at once. You chose a slow fade for an artwork because you liked the pause. Those decisions belong to different projects. Preserve the context and leave a missing reason blank.

Over time, choices, rejections and hand edits can suggest patterns. Ask before turning one into a reusable rule or carrying it to another project. Let people see, correct and forget what Studio remembers. A familiar collaborator knows when to ask, “Do you want that same quiet motion here?”

## Finish in code

“Already real” means the design has been running against the project’s code all along. The designer decides what reaches the repository. Before approval, every edit answers one question, **What else changes?** Round a button on checkout and Studio shows sign-up and settings changing too. Choose “only here” or “everywhere”, approve once and undo once. Show the scope, protect intervening edits and check a fresh run against the approved result. A visual match still leaves behaviour to test.

## How we’ll know

Prove it first on an ordinary product screen, where the real test is keeping the layout, behaviour and data intact. Repeat it on a moving artwork, where delay is obvious. Give a designer their own project. Can they open it in seconds, make a meaningful change without help, find something surprising, leave and return to it? Can they keep that exact change in the app they ship?

**The strongest signal is that they come back without being asked and finish a second change.**
