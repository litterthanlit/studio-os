/** Someone opens Studio for the first time. It finds their app and their agent, asks each thing once, and then they are working. */
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { alive, inPage, ready, SHOP, sleep, stage, within } from "./fixtures/mac-app";

async function main() {
  if (!await ready("Mac first run proof")) return;
  const { home, write, git, css, notes, serverPid, running, now, launch, askFor, clear } = await stage();
  // Installed already, and one Studio can tell is a web app.
  write("code/shop/package.json", JSON.stringify({ ...JSON.parse(SHOP["package.json"]), devDependencies: { vite: "*" } }));
  write("code/shop/node_modules/.keep", "");
  write("code/shop/.gitignore", "node_modules\n");
  write("code/notes/package.json", JSON.stringify({ name: "notes", scripts: { start: "node ." } }));
  git("add", "-A");
  git("commit", "-qm", "vite");
  const kept = () => JSON.parse(readFileSync(path.join(home, "studio", "studio-os.json"), "utf8")) as { welcomed?: boolean; last?: string };
  type View = { getVisible(): boolean; webContents?: { getURL(): string } };
  /** How many of their pages show. */
  const theirPages = () => now.app!.evaluate(({ BaseWindow }) => (BaseWindow.getAllWindows()[0].contentView.children as View[])
    .filter((view) => view.webContents?.getURL().startsWith("http") && view.getVisible()).length);

  try {
    const first = await launch();
    const { ui } = first;
    /** Only ever Enter, on the answer that is already picked and already has the keyboard. */
    const next = async () => {
      await within(() => ui.evaluate(() => document.activeElement instanceof HTMLInputElement && document.activeElement.checked), "Nothing has the keyboard.");
      await ui.keyboard.press("Enter");
    };
    await first.see("Hello.");
    await first.see("Which app are you working on?");
    await within(() => ui.getByRole("radio", { name: /shop/ }).isChecked(), "Their app was not found and picked.");
    assert.equal(await ui.getByRole("radio").count(), 1, "Only apps with a page are offered.");
    // What it runs and that Studio remembers it, next to a button that says what it does.
    await first.see(/Runs npm run dev in this folder\. Studio remembers this/);
    await ui.getByRole("button", { name: "Run shop", exact: true }).waitFor();
    assert.ok(!existsSync(path.join(home, "server.pid")), "Nothing of theirs runs before they say so.");
    await first.shot("which app");
    await next();
    await first.see("Who makes your ideas?");
    await within(() => ui.getByRole("radio", { name: /Claude Code/ }).isChecked(), "Their agent was not found and picked.");
    await within(() => existsSync(path.join(home, "server.pid")) && running.add(serverPid()), "The app doesn’t start behind the question.");
    assert.deepEqual(notes(), [], "No agent starts before they say so.");
    assert.equal(await theirPages(), 0, "Their app waits until the setup is over.");
    assert.equal(kept().welcomed, undefined);
    await first.shot("who");
    await next();

    await within(async () => (await theirPages()) === 1, "They never got to their app.");
    const page = await first.theirs();
    const theirs = await inPage(page);
    await theirs.find("button", /^Change something$/);
    assert.equal(kept().welcomed, true);
    const { pid } = await within(() => notes()[0], "The agent never started.");
    running.add(Number(pid));
    assert.ok(!notes().some(({ answered }) => answered), "Their app is there while the agent still connects.");
    await first.shot("their app");
    console.log("  twice Enter, and their app fills the window");

    // The agent's own question comes beside it.
    await first.see(/Answer below\./);
    // Another size, and the agent draws its question again. It is still a question.
    await now.app!.evaluate(({ BaseWindow }) => { const window = BaseWindow.getAllWindows()[0]!; const [width, height] = window.getSize(); window.setSize(width! - 60, height!); });
    await sleep(1500);
    assert.ok(await ui.getByText(/Answer below\./).isVisible(), "Drawing the question again answers nothing.");
    await first.shot("one question");
    await ui.locator("#view-agent textarea").press("y");
    await within(async () => !(await ui.locator("#panel").isVisible()), "The drawer stayed.");
    console.log("  one answer, and the agent is there");

    const before = css();
    await askFor(page, "Make it rounder");
    await theirs.find("radio", /Round 1/);
    assert.equal(notes().filter(({ started }) => started).length, 1, "The agent was already there.");
    assert.equal(await ui.locator("#panel").isVisible(), false, "Nothing gets between them and their first idea.");
    await first.shot("first ideas");
    await first.quit();
    assert.equal(css(), before);
    await within(() => [...running].every((each) => !alive(each)), "Something they never started themselves is still running.", 3000);
    console.log("  the first ideas come without another question");

    const second = await launch();
    await (await inPage(await second.theirs())).find("button", /^Change something$/);
    running.add(serverPid());
    assert.equal(await second.ui.getByText("Hello.").count(), 0, "It says hello once.");
    await second.shot("the next day");
    await second.quit();
    await within(() => [...running].every((each) => !alive(each)), "The second time left something running.", 3000);
    console.log("  the next day their app is simply there");
    console.log("Mac first run proof passed.");
  } catch (error) {
    console.error("The agent’s side:", notes());
    throw error;
  } finally {
    await clear();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
