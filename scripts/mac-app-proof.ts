/** Someone who knows Studio's Mac app opens a folder, asks for ideas and keeps one. Their own agent starts by itself, and nothing is left behind. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { alive, inPage, press, ready, SHOP, sleep, stage, within } from "./fixtures/mac-app";

async function main() {
  if (!await ready("Mac app proof")) return;
  const { home, shop, studio, write, git, css, notes, serverPid, running, now, launch, askFor, clear } = await stage();
  write("studio/studio-os.json", JSON.stringify({ welcomed: true }));
  try {
    const first = await launch();
    const { ui } = first;
    await first.see("Open your app");
    await first.shot("open");
    await ui.getByRole("button", { name: /Choose/ }).click();
    await first.see("Run shop?");
    await first.see("npm run dev");
    assert.ok(!existsSync(path.join(home, "server.pid")), "Nothing of theirs runs before they say so.");
    await first.shot("run");
    await ui.getByRole("button", { name: /^Run/ }).click();
    const page = await first.theirs();
    const theirs = await inPage(page);
    await theirs.find("button", /^Change something$/);
    running.add(serverPid());
    assert.deepEqual(notes(), [], "No agent starts before there is something to do.");
    await first.shot("app");
    console.log("  a folder becomes a running app, with nothing to set up");

    await page.getByRole("link", { name: "Second window" }).click();
    const popup = await within(() => now.app!.context().pages().find((each) => each !== page && each.url() === page.url()), "The app's own second window never opened.");
    await (await inPage(popup)).find("button", /^Change something$/);
    await popup.close();

    await askFor(page, "Make it rounder");
    await first.see("Who makes your ideas?");
    await within(async () => await ui.getByRole("button", { name: /Claude Code/ }).isEnabled(), "Their agent was never found.");
    await theirs.find("StaticText", /^Choose who makes your ideas first\.$/);
    await first.shot("choose");
    await ui.getByRole("button", { name: /Claude Code/ }).first().click();
    const { started, cwd, pid, electron } = await within(() => notes()[0], "The agent never started.");
    running.add(Number(pid));
    assert.equal(cwd, shop);
    assert.deepEqual(electron, [], "Nothing of Studio's own reaches the agent.");
    assert.deepEqual((started as string[]).slice(1, 2), ["--allowedTools"]);
    assert.doesNotMatch(String(started), /skip-permissions|bypass/);
    await first.see(/needs you/i);
    assert.equal(notes().length, 1, "Studio never answers for the person.");
    await first.shot("needs-you");

    await theirs.find("StaticText", /^Claude Code is waiting for you\.$/);
    // Real keys, to see where they land. Only X can be told to press them.
    const keyboard = process.platform === "linux";
    if (!keyboard) console.log("  real keys skipped (they need an X display)");
    const note = page.getByRole("textbox", { name: "Note" });
    // Every view's document says it has the focus. Only the app knows which view the keys go to.
    const keysGoTo = () => now.app!.evaluate((modules) => (modules as { webContents: { getFocusedWebContents(): { getURL(): string } | null } }).webContents.getFocusedWebContents()?.getURL() ?? "");
    const inTerminal = async () => (await keysGoTo()).startsWith("studio-app:")
      && await ui.evaluate(() => document.activeElement?.closest("#view-agent") !== null && document.activeElement?.tagName === "TEXTAREA");
    if (keyboard) {
      // Choosing an agent took the chooser away, so the keyboard went to their page.
      await note.focus();
      await press("q");
      assert.equal(await note.inputValue(), "q", "The drawer that Studio opens takes no keys.");
      await press("Control_L+j");
      await within(inTerminal, "The shortcut never moved the keyboard into the open drawer.");
    } else await ui.locator("#view-agent .xterm-helper-textarea").focus();
    // They answer it in Studio's own terminal, with the keyboard.
    if (keyboard) await press("y");
    else await ui.keyboard.press("y");
    await within(() => notes().find(({ answered }) => answered === "y"), "What they typed never reached the agent.");
    const { said } = await within(() => notes().find(({ said: text }) => /Make it rounder/.test(String(text))), "The agent never heard what they want.", 30_000);
    assert.match(String(said), /“Order now”/);
    await within(async () => !(await ui.locator("#panel").isVisible()), "The terminal stayed after the agent had what it needs.");
    if (keyboard) {
      // The drawer closed itself with the keyboard in it. Their page reloads as ideas arrive, so ask where keys go.
      await within(async () => (await keysGoTo()) === page.url(), "The drawer closed itself, and the keyboard did not come back.");
    }
    for (const name of [/Round 1/, /Round 2/, /Round 3/]) await theirs.find("radio", name);
    await first.shot("ideas");
    assert.match(css(), /border-radius: 4px/, "Trying the ideas out leaves the code as it was.");
    await theirs.click("radio", /Round 2/);
    await within(() => /border-radius: 14px/.test(css()), "The idea never showed.");
    await within(async () => await page.getByRole("button", { name: "Order now" }).evaluate((button) => getComputedStyle(button).borderRadius) === "14px", "The page never drew the idea.");
    await first.shot("trying");
    await theirs.click("button", /^Keep B$/);
    await theirs.click("button", /^Done$/);
    await within(() => notes().some(({ said: text }) => /kept B · Round 2/.test(String(text))), "The agent never heard what was kept.", 30_000);
    assert.match(css(), /border-radius: 14px/);
    assert.equal(git("status", "--short").trim(), "M app.css", "Only what they kept is in their repo.");
    await first.shot("kept");
    if (keyboard) {
      const drawer = () => ui.locator("#panel").isVisible();
      // Nothing reloads their page now.
      await note.fill("");
      await note.focus();
      await press("Control_L+j");
      await within(inTerminal, "The shortcut never opened the drawer with the keyboard in it.");
      await press("k");
      assert.equal(await note.inputValue(), "");
      await press("Control_L+j");
      await within(async () => !(await drawer()), "The shortcut never closed the drawer.");
      await press("w");
      assert.equal(await note.inputValue(), "w", "Closing the drawer did not return to the page.");

      // Switching places takes the keyboard along, both ways.
      await press("Control_L+2");
      await within(async () => (await keysGoTo()).startsWith(`${studio}/`), "The keyboard did not go to the canvas.");
      await press("Control_L+1");
      await within(async () => (await keysGoTo()) === page.url(), "The keyboard did not come back from the canvas.");
      await press("r");
      await within(async () => await note.inputValue() === "wr", "Back in the app, the keyboard was nowhere.");

      // Zoom goes where the keyboard is.
      type Zoomed = { getURL(): string; getZoomFactor(): number };
      // Theirs first, then the interface.
      const zooms = () => now.app!.evaluate((modules) => (modules as { webContents: { getAllWebContents(): Zoomed[] } }).webContents.getAllWebContents()
        .filter((each) => /^(studio-app:|http:\/\/localhost:)/.test(each.getURL())).sort((a, b) => a.getURL().localeCompare(b.getURL())).map((each: { getZoomFactor(): number }) => each.getZoomFactor().toFixed(2)));
      await press("Control_L+Shift_L+equal");
      await within(async () => (await zooms())[0] !== "1.00", "Their page never zoomed.");
      assert.equal((await zooms())[1], "1.00");
      await press("Control_L+0", "Control_L+j");
      await within(inTerminal, "No terminal to zoom from.");
      await press("Control_L+Shift_L+equal", "Control_L+Shift_L+equal", "Control_L+Shift_L+equal", "Control_L+Shift_L+equal", "Control_L+Shift_L+equal");
      await within(async () => (await zooms())[1] === "2.00", "The interface never reached 200%.");
      assert.equal((await zooms())[0], "1.00");
      await within(() => JSON.parse(readFileSync(path.join(home, "studio", "studio-os.json"), "utf8")).zoom === 2, "The size was not kept.");
      await first.shot("interface-200");
      await press("Control_L+minus", "Control_L+0");
      await within(async () => (await zooms())[1] === "1.00", "The interface never came back to its own size.");
      await press("Control_L+j");
      await within(async () => !(await drawer()), "The drawer stayed.");
      console.log("  real keys land where the person is, through the drawer, the canvas and zoom");
    }
    console.log("  their own agent starts by itself, asks them once, and one idea is kept");

    const kept = css();
    await askFor(page, "Rounder still");
    await theirs.find("radio", /Round 3/);
    await theirs.click("radio", /Round 3/);
    await sleep(600);
    await first.quit();
    assert.equal(css(), kept, "Quitting while an idea shows puts their code back.");
    await within(() => [...running].every((each) => !alive(each)), "Something they never started themselves is still running.", 3000);
    console.log("  quitting in the middle puts everything back and leaves nothing running");

    const second = await launch();
    await (await inPage(await second.theirs())).find("button", /^Change something$/);
    running.add(serverPid());
    console.log("  the next time their app is simply there");

    const again = await askFor(await second.theirs(), "Rounder again");
    const { pid: next } = await within(() => notes().filter(({ started: each }) => each)[1], "Their agent never started again.", 30_000);
    running.add(Number(next));
    await second.see(/needs you/i);
    await second.ui.locator("#view-agent .xterm-helper-textarea").focus();
    await second.ui.keyboard.press("y");
    await again.click("radio", /Round 1/);
    await within(() => css() !== kept, "The idea never showed.");
    const gone = now.app!.waitForEvent("close");
    now.app!.process().kill("SIGKILL");
    await gone;
    now.app = undefined;
    assert.notEqual(css(), kept);
    write("code/shop/server.mjs", "throw new Error('No database.');\n");
    const third = await launch();
    await third.see("Your app stopped");
    await third.see(/Your files are back as they were/);
    await third.shot("after a crash");
    assert.equal(css(), kept, "Their code comes back after a crash, even when their app doesn’t start.");
    await third.quit();
    write("code/shop/server.mjs", SHOP["server.mjs"]);
    await within(() => [...running].every((each) => !alive(each)), "The crash left something running.", 3000);
    assert.equal(git("status", "--short").trim(), "M app.css");
    console.log("  after a crash their code is back before their app has to start");

    // A folder without Git, and then the same folder after doing what Studio says.
    const loose = path.join(home, "code", "loose");
    for (const [file, text] of Object.entries(SHOP)) write(`code/loose/${file}`, text);
    const fourth = await launch();
    await fourth.ui.evaluate(() => void (window as unknown as { studio: { ask: { closeApp(): void } } }).studio.ask.closeApp());
    await now.app!.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, loose);
    await fourth.ui.getByRole("button", { name: "Choose folder" }).click();
    await fourth.ui.getByRole("button", { name: /^Run/ }).click();
    await fourth.see(/Run git init in this folder, then open it again\./);
    await (await fourth.theirs()).getByRole("button", { name: "Order now" }).waitFor();
    running.add(serverPid());
    await fourth.shot("no-git");
    execFileSync("git", ["init", "-q"], { cwd: loose });
    await fourth.ui.evaluate((folder) => void (window as unknown as { studio: { ask: { openRecent(folder: string): void } } }).studio.ask.openRecent(folder), loose);
    // The app starts again from the beginning, on a new port.
    await within(() => serverPid() && !running.has(serverPid()), "The folder never opened again.", 20_000);
    running.add(serverPid());
    const back = await within(async () => {
      const page = now.app!.context().pages().find((each) => each.url().startsWith("http://localhost:"));
      return page && (await page.getByRole("button", { name: "Order now" }).count()) ? page : null;
    }, "The app never came back.", 20_000);
    const asked = await askFor(back, "Make it bolder");
    await fourth.see(/Answer below\./);
    await fourth.ui.locator("#view-agent .xterm-helper-textarea").focus();
    await fourth.ui.keyboard.press("y");
    await asked.find("radio", /Round 1/);
    assert.equal(await fourth.ui.getByText(/Run git init/).count(), 0);
    await fourth.quit();
    await within(() => [...running].every((each) => !alive(each)), "The fourth time left something running.", 3000);
    console.log("  after git init, opening the folder again gives ideas");
    console.log("Mac app proof passed.");
  } catch (error) {
    console.error("The agent’s side:", notes());
    throw error;
  } finally {
    await clear();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
