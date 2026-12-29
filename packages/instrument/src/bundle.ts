import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

async function bundle(entry: string, globalName?: string) {
  const { outputFiles } = await build({ entryPoints: [here(entry)], bundle: true, write: false, format: "iife", globalName, target: "es2022", minify: true, legalComments: "none" });
  return outputFiles[0].text.trim();
}

export const pageScript = () => bundle("./page/runtime.ts", "StudioPage");
export const stillScript = () => bundle("./page/still.ts", "StudioStill");
export const workshopScript = () => bundle("./page/workshop.ts", "StudioWorkshop");
export const deckScript = () => bundle("./deck/main.ts");
