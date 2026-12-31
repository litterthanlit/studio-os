import assert from "node:assert/strict";
import { build } from "esbuild";
import { launchBrowser } from "./browser";

async function proof() {
  const fixtures: Record<string, string> = {
    "./LiveScreens": `
      export const EditScreen = ({ref}) => <a ref={ref} data-screen-editor href="#edit">Edit</a>;
      export const SavedScreen = () => null, ScreenEdits = () => null, RedesignScreen = () => null;`,
    "@/lib/canvas/canvas-store": `
      export const useCanvasSelector = pick => pick(window.camera);
      export const useCanvasDispatch = () => action => {
        if (action.type === "SELECT_ITEM") window.show({ selected: true });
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
      const view = { x:-210, y:100, zoom:1 };
      window.show = patch => {
        Object.assign(view, patch);
        const {x,y,zoom,selected} = view;
        window.camera = { selection:{ selectedItemIds:selected ? ["screen"] : [] }, viewport:{zoom, pan:{x,y}} };
        root.render(<div data-canvas-zoom={zoom} style={{transformOrigin:"top left", transform:"translate("+x+"px,"+y+"px) scale("+zoom+")"}}>
          <CanvasReference item={{...item}} />
        </div>);
      };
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
      @media(max-width:920px){.editor-left-panel{width:40px;left:12px}.editor-inspector{display:none}}</style>
      <main><div class="editor-canvas-surface"></div><header></header><aside class="editor-left-panel"></aside><aside class="editor-inspector"></aside></main>`);
    await page.addScriptTag({ content: script.outputFiles[0].text });
    await page.locator(".canvas-reference").click({ position: { x: 530, y: 200 } });
    const edit = page.locator("[data-screen-editor]");
    const show = async (view: { x?: number; y?: number; zoom?: number; selected?: boolean }) => {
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
    await page.setViewportSize({ width: 390, height: 844 });
    await check(64, 390, 776);
    console.log(
      "ok  Edit follows the visible part of the screen through zoom, panel and phone changes without moving the canvas",
    );
  } finally {
    await browser.close();
  }
}
void proof();
