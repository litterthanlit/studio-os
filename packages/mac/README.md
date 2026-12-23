# Studio OS for Mac

Open your app, point at part of it, and see three ideas in place. Shape one by hand and keep it. Your own coding agent makes the ideas.

It needs macOS 13 or newer. You also need Claude Code, Codex or Cursor’s `cursor-agent`, installed and signed in by you. Your app’s folder has to use Git, so nothing of yours can get lost.

## Make the app on your Mac

You need [Node](https://nodejs.org) 22.12 or newer. In Terminal:

```bash
git clone https://github.com/litterthanlit/studio-os.git
cd studio-os
npm ci
npm --prefix packages/mac ci
npm --prefix packages/mac run app
open "packages/mac/release/Studio OS.app"
```

You can also drag `Studio OS.app` from `packages/mac/release` to Applications. An app you build yourself opens without a warning. To update, pull the latest code, run the last three commands again, and replace the copy in Applications.

## Open your app

The first time, Studio says hello and asks two things.

1. **Which app are you working on?** Studio finds the web apps in your home folder and picks the one you worked on last. Next to it is the command it runs, and nothing runs until you click **Run**. It doesn’t look in Desktop, Documents or Downloads, because macOS would stop you with a question. Choose the folder yourself if your app is there.
2. **Who makes your ideas?** Studio finds the coding agents you have installed. You can also set one up later.

Your app starts while you answer, and fills the window as soon as it is ready. Your agent connects beside it. If it has a question of its own, such as whether you trust the folder or how to sign in, its terminal opens under your app and stays marked **Needs you** until you answer.

Choose **Change something**, point at a part of it and say what you would like to see. The next time you open Studio, your app is already there.

Studio always shows the command before it runs a folder for the first time, because running a folder runs its code. It uses your `dev` or `start` script, and installs packages first if they are missing. It remembers your yes for exactly that: the package manager, the text of the script, and the scripts that run with it. If one of them changes, or packages have to be installed again, Studio asks again. That includes the scripts of another package that yours starts by name, such as `npm run dev --workspace web`. If Studio can’t find that package, it asks every time. It compares the scripts in `package.json`. It doesn’t look for changes in the code they run, or in what a tool such as Turborepo starts from them. If it can’t tell where your app is running, it asks for the address.

To open another app, choose **File** > **Open App**.

Read [how ideas work](../connect/README.md#try-ideas-in-the-running-app) for what happens to your code.

When you close your app, your files go back first. Then Studio ends everything it started, except a program that your script moved into the background on purpose, such as a database. If Studio is ever killed, your files go back the next time you open the folder.

## Your agent

Studio starts the agent you have installed, in a terminal inside the window, with one opening message. It asks the agent to make your ideas with Studio’s command. The terminal stays closed until the agent needs you. Click your agent’s name in the bar or press Command J to open or close it yourself. You sign in to your agent yourself. Studio never reads that sign-in, and never types an answer for you.

- **Claude Code** may run Studio’s ideas command and edit files in `.studio-os/ideas/` without asking. For anything else it follows your own settings.
- **Codex** and **Cursor** get no extra permission from Studio. They ask you as they normally would.

Studio never tells an agent to skip its permission questions. It writes its command to `~/.studio-os/bin/studio-os`. That command uses the Node on your computer.

Your app’s sign-in is saved in Studio’s own folder in `~/Library/Application Support`, apart from your browser. It isn’t encrypted, so don’t use this app on an account you share.

## Open a zip that someone else built

Take the `arm64` zip for a Mac with Apple silicon, or the `x64` zip for an Intel Mac. Only open it if you trust the person who sent it.

macOS warns you, because Apple hasn’t checked this app.

1. Unzip it and drag `Studio OS.app` to Applications.
2. Open it once, then close the warning.
3. Choose Apple menu > **System Settings** > **Privacy & Security**.
4. Go to **Security**, then click **Open**.
5. Click **Open Anyway**. The button is there for about an hour after you tried to open the app.
6. Enter your login password, then click **OK**.

These are Apple’s own steps: [Open a Mac app from an unknown developer](https://support.apple.com/en-us/guide/mac-help/mh40616/mac). Apple also explains [how to open apps safely](https://support.apple.com/en-us/102445). If your Mac says something else, follow Apple’s page, or build the app yourself.

## Not in this version

- Taking the picture for **Show the result**. Studio’s website still does that with its [browser helper](../connect/README.md#show-your-running-app-to-studio).
- Saving the choices you make in your app to Studio.
- Cloud agents.
- More than one app at a time.
- Automatic updates.
- Apple signing and notarisation.

## For developers

| Command, from the repo root | What it does |
| --- | --- |
| `npm --prefix packages/mac start` | Builds and runs the app without packaging it. |
| `npm --prefix packages/mac run typecheck` | Checks the types. |
| `npm --prefix packages/mac run app` | Builds, packages, signs and zips. |
| `npm --prefix packages/mac run check` | Proves the finished app. |
| `npm --prefix packages/mac run tryout` | Writes the try-out page to `packages/mac/tryout/dist/tryout.html`. |
| `npm run proof:all -- proof:mac` | Runs the Mac proofs. |

**The try-out page** is one file that works offline. It has the real interface and the real page layer. The shop, the agent and saving are simulated, and the page says so. Building it needs `npm ci` in both places, as above, and Playwright’s Chromium, which takes the pictures for the cards. Change the files in `tryout/` and build it again. Don’t edit the finished page.

**Packaging** (`scripts/package.mjs`) takes `dist/` and `node-pty` for one architecture, and nothing else. Add `-- --arch x64` or `-- --arch arm64` to choose. The default is your Mac’s own, or `arm64` on other systems. The app and zips land in `release/`.

**Signing** is ad-hoc, because there is no Apple Developer account. A Mac uses its own `codesign`. Linux needs `rcodesign` 0.29.0 or newer from [apple-platform-rs](https://github.com/indygreg/apple-platform-rs/releases). Check the download against its `.sha256` file, then put it on your `PATH` or set `RCODESIGN` to it. `--no-sign` skips signing, for an app you only want to check.

**The check** (`scripts/check.mjs`) reads the app without a Mac: signatures, architecture, links, the archive, fuses, `Info.plist`, the icon, size, and anything of the build computer left inside. Give it a path to check another copy, and `--unsigned` for an unsigned one.

**Fuses** are in `scripts/app.mjs`. The app can’t be run as plain Node, takes no Node options or debugger arguments, and loads only its own checked archive. Cookie encryption is off. It keeps a key in the Keychain, and an ad-hoc signature changes with each build, so you could be asked for your password after every one.

**The icon** is committed. Change it with `node packages/mac/scripts/icon.mjs`, which needs Playwright’s Chromium.

**CI** builds and checks an unsigned `arm64` app on Linux, and runs the Mac proofs there. No job runs on macOS.
