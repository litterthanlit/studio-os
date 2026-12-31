import assert from "node:assert/strict";
import { build } from "esbuild";
import { launchBrowser } from "./browser";

async function proof() {
  const fixtures: Record<string, string> = {
    "./LiveScreens": `
      export const EditScreen = ({ref,item}) => <a ref={ref} data-screen-editor href={"#"+item.captureSourceRoute}
        onClick={()=>{window.edits++;window.route=item.captureSourceRoute}}>Edit</a>;
      export const SavedScreen = () => null, ScreenEdits = () => null, RedesignScreen = () => null;`,
    "@/lib/canvas/canvas-store": `
      export const useCanvasSelector = pick => pick(window.camera);
      export const useCanvasDispatch = () => action => {
        if (action.type === "SELECT_ITEM") {
          const ids = window.camera.selection.selectedItemIds;
          const id = action.itemId;
          window.show({ selected: !action.addToSelection ? [id] :
            ids.includes(id) ? ids.filter(other => other !== id) : [...ids,id] });
        }
        if (action.type === "SET_VIEWPORT") window.show({ ...action.pan, zoom:action.zoom });
      };`,
  };
  const script = await build({
    stdin: {
      contents: `
      import { createRoot } from "react-dom/client";
      import { CanvasReference } from "./app/canvas-v1/components/CanvasReference";
      const root = createRoot(document.querySelector(".editor-canvas-surface"));
      const item = { id:"screen", kind:"reference", title:"Home", referenceKind:"current-screen",
        imageUrl:"data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>", captureSourceRoute:"/", x:0, y:0, width:800, height:800 };
      const view = { x:-210, y:100, zoom:1, selected:[] };
      window.show = patch => {
        Object.assign(view, patch);
        const {x,y,zoom,selected} = view;
        window.camera = { selection:{ selectedItemIds:selected }, viewport:{zoom, pan:{x,y}} };
        root.render(<div data-canvas-zoom={zoom} style={{transformOrigin:"top left", transform:"translate("+x+"px,"+y+"px) scale("+zoom+")"}}>
          <CanvasReference item={{...item}} />
          {view.pair && <CanvasReference item={{...item,id:"second",x:920,title:"Pricing",captureSourceRoute:"/pricing"}} />}
        </div>);
      };
      window.edits = 0;
      window.addEventListener("studio:focus-screen", event => {
        if (event.detail === item.id) window.show({ x:130, y:130, zoom:0.25, selected:[item.id] });
      });
      window.show({});
    `,
      resolveDir: process.cwd(),
      loader: "tsx",
    },
    bundle: true,
    write: false,
    jsx: "automatic",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [
      {
        name: "fixture",
        setup(builder) {
          builder.onResolve({ filter: /.*/ }, ({ path }) =>
            Object.hasOwn(fixtures, path) ? { path, namespace: "fixture" } : undefined,
          );
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
            contents: fixtures[path],
            loader: "tsx",
            resolveDir: process.cwd(),
          }));
        },
      },
    ],
  });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 1000, height: 720 } });
    page.setDefaultTimeout(3000);
    await page.setContent(`<style>body{margin:0}*{box-sizing:border-box} .absolute,aside,header{position:absolute} .relative{position:relative}
      .editor-canvas-surface{height:100vh;overflow:hidden;position:relative} aside{top:84px;bottom:0;width:180px;background:silver}
      header{height:84px;top:0;left:0;right:0;background:white}
      .pointer-events-none{pointer-events:none}
      .editor-inspector{right:0}.flex{display:flex}.flex-wrap{flex-wrap:wrap}.p-2{padding:8px}img{width:100%;height:100%}
      a,button{display:inline-flex;align-items:center;height:36px;padding:8px}
      a{min-width:80px}
      button.h-full{display:block;width:100%;height:100%;padding:0;border:none}
      @media(max-width:920px){.editor-left-panel{width:40px;left:12px}.editor-inspector{display:none}}</style>
      <button style="position:absolute" id="before">Before</button>
      <main><div class="editor-canvas-surface"></div><header></header><aside class="editor-left-panel"></aside><aside class="editor-inspector"></aside></main>`);
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.locator(".canvas-reference").click({ position: { x: 530, y: 200 } });
    const edit = page.locator("[data-screen-editor]");
    // Sample the very first frame by the new viewport. A later ResizeObserver
    // callback can otherwise hide an offscreen bar by the time Playwright reads it.
    type View = Window & { firstActions?: DOMRectReadOnly };
    const watchResize = () => edit.evaluate((el) => {
      delete (window as View).firstActions;
      window.addEventListener("resize", () => requestAnimationFrame(() => {
        (window as View).firstActions = el.parentElement!.parentElement!.getBoundingClientRect().toJSON();
      }), { once: true });
    });
    const firstFrame = async (left: number, right: number, bottom: number) => {
      const sample = await page.waitForFunction(() => (window as View).firstActions);
      const box = await sample.jsonValue();
      assert(box && box.left >= left && box.right <= right && box.top >= 92 && box.bottom <= bottom, JSON.stringify(box));
    };
    const show = async (view: { x?: number; y?: number; zoom?: number; selected?: string[]; pair?: boolean }) => {
      await page.evaluate(`window.show(${JSON.stringify(view)})`);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
    };
    const check = async (left = 192, right = 808, bottom = 652) => {
      assert(await edit.isVisible(), "A visible screen has an Edit action");
      const box = await edit.evaluate((el) => el.parentElement!.parentElement!.getBoundingClientRect().toJSON());
      assert(box.left >= left && box.right <= right && box.top >= 92 && box.bottom <= bottom, JSON.stringify(box));
      const world = page.locator("[data-canvas-zoom]");
      const camera = await world.evaluate((el) => el.getAttribute("style"));
      await edit.click();
      assert.equal(await world.evaluate((el) => el.getAttribute("style")), camera);
      assert.deepEqual(
        await page.locator(".editor-canvas-surface").evaluate((el) => [el.scrollLeft, el.scrollTop]),
        [0, 0],
      );
      return box;
    };
    await check();
    await show({ x: 245, y: 130, zoom: 0.25 });
    const natural = await check();
    assert.deepEqual([natural.x, natural.y], [245, 336], "Keep the usual position when it fits");
    await show({ x: 780, y: 130, zoom: 2 });
    await check();
    await page.locator(".editor-inspector").evaluate((el) => (el.style.width = "196px"));
    await show({});
    await check(192, 792);
    await show({ x: 320, y: -714, zoom: 1 });
    await check();
    await show({ x: -615, y: 100 }); // five pixels between the picture's edge and the left panel
    await check();
    await show({ x: -625 });
    assert(
      !(await edit.isVisible()),
      "A screen hidden behind a panel must not cover other screens with its actions",
    );
    await show({ x: 1100 });
    assert(!(await edit.isVisible()), "An offscreen picture leaves no floating actions");
    await show({ x: 120, y: 150 });
    await watchResize();
    await page.setViewportSize({ width: 390, height: 844 });
    await firstFrame(64, 390, 776);
    await check(64, 390, 776);
    // A wider face may arrive after layout. Both the resized row and the
    // next viewport must fit without moving the camera or waiting for motion.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const font = await page.addStyleTag({ content: `
      .editor-canvas-surface :is(a,button){font:20px sans-serif}
      @media(prefers-reduced-motion:reduce){[data-canvas-zoom]{transition-duration:0.01ms!important}}
    ` });
    await page.evaluate(() => document.fonts.ready);
    await show({});
    const wider = await check(64, 390, 776);
    assert(wider.width > natural.width, "The changed font must grow the action bar");
    await watchResize();
    await page.setViewportSize({ width: 1000, height: 720 });
    await firstFrame(192, 792, 652);
    await check(192, 792, 652);
    await watchResize();
    await page.setViewportSize({ width: 390, height: 844 });
    await firstFrame(64, 390, 776);
    await check(64, 390, 776);
    const world = page.locator("[data-canvas-zoom]");
    await world.evaluate((el) => { el.style.transition = "transform 150ms ease-out"; });
    await show({ x: 350, y: 130, zoom: 0.5 });
    await check(64, 390, 776);
    await font.evaluate((el) => el.parentNode!.removeChild(el));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    // Hold a real canvas zoom halfway through. Sampling by wall time can
    // miss the entire transition on a busy runner.
    await world.evaluate((el) => {
      const start = new MutationObserver(() => {
        start.disconnect();
        el.getAnimations()[0]!.playbackRate = 0;
      });
      start.observe(el, { attributeFilter: ["style"] });
    });
    await show({ x: 120, zoom: 1 });
    assert.equal(await world.evaluate((el) => el.getAnimations()[0]?.playbackRate), 0);
    await world.evaluate((el) => { el.getAnimations()[0]!.currentTime = 75; });
    await show({});
    await check(64, 390, 776);
    await world.evaluate((el) => {
      const zoom = el.getAnimations()[0]!;
      zoom.playbackRate = 1;
      zoom.finish();
    });
    await show({});
    await check(64, 390, 776);
    await world.evaluate((el) => el.style.removeProperty("transition"));
    console.log(
      "ok  Edit follows the visible part of the screen through zoom, panel and phone changes without moving the canvas",
    );
    const select = page.getByRole("button", { name: "Select screen Home" });
    for (const [width, x, key, expectedX] of [
      [390, 130, "Enter", 130],
      [390, 350, "Space", 350],
      [390, 950, "Enter", 127],
      [1000, 265, "Space", 265],
    ] as const) {
      await page.setViewportSize({ width, height: 844 });
      await show({ x, y: 130, zoom: 0.25, selected: [] });
      await page.locator("#before").focus();
      await page.keyboard.press("Tab");
      assert.equal(await select.count(), 1, "The picture has a named screen button");
      assert(await select.evaluate((el) => el.matches(":focus-visible")));
      assert.equal(await select.getAttribute("aria-pressed"), "false");
      assert.equal(await page.locator("[data-selection-outline] rect").getAttribute("stroke-width"), "3");
      const picture = page.getByRole("img", { name: "Home", exact: true });
      assert.equal((await picture.boundingBox())!.x, expectedX, "Pan only for fully hidden screens");
      await page.keyboard.press(key);
      assert.equal(await select.getAttribute("aria-pressed"), "true");
      await page.keyboard.press("Tab");
      assert(await edit.evaluate((el) => el.matches(":focus-visible")));
      const edits = await page.evaluate<number>("window.edits");
      await page.keyboard.press("Enter");
      assert.equal(await page.evaluate("window.edits"), edits + 1);
      assert.deepEqual(
        await page.locator(".editor-canvas-surface").evaluate((el) => [el.scrollLeft, el.scrollTop]),
        [0, 0],
      );
    }
    console.log("ok  Tab finds every screen, Enter and Space select it and the next Tab reaches Edit");
    await page.locator(".editor-inspector").evaluate((el) => el.style.removeProperty("width"));
    await show({ x: 630, y: 120, zoom: 0.1, selected: [], pair: true });
    const pricing = page.getByRole("button", { name: "Select screen Pricing" });
    await select.click();
    assert((await check()).width > 178, "Both action bars would clamp against the inspector");
    assert.equal(await page.evaluate("window.route"), "/");
    await pricing.click({ modifiers: ["Shift"] });
    assert.equal(await page.locator('[aria-pressed="true"]').count(), 2);
    const actions = await edit.evaluateAll((links) =>
      links.map((link) => {
        const { x, y } = link.getBoundingClientRect();
        return { x, y, route: link.getAttribute("href") };
      }),
    );
    assert.deepEqual(actions, [], "Edit must refer to one selected screen");
    await select.click({ modifiers: ["Shift"] });
    await check();
    assert.equal(await page.evaluate("window.route"), "/pricing");
    await select.click({ modifiers: ["Shift"] });
    assert.equal(await edit.count(), 0);
    await select.click();
    await check();
    assert.equal(await page.evaluate("window.route"), "/");
    console.log("ok  Two selected screens cannot overlap Edit links or open the wrong page");
  } finally {
    await browser.close();
  }
}
void proof();
