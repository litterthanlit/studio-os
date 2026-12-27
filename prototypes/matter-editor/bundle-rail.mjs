import fs from "node:fs";
import path from "node:path";
import postcss from "postcss";
import tailwind from "@tailwindcss/postcss";
const globals = path.resolve(import.meta.dirname, "../../app/globals.css");
const root = path.dirname(globals);
const source = fs
  .readFileSync(globals, "utf8")
  .replace(
    '@import "tailwindcss";',
    '@import "tailwindcss" source(none);\n@source "./canvas-v1/components/inspector";\n@source "./canvas-v1/components/ColorPickerPopover.tsx";\n@source "./canvas-v1/components/EditorIcons.tsx";\n@source "../components/ui";',
  );
const { css } = await postcss([
  tailwind({ base: root, optimize: true }),
]).process(source, { from: globals });
export const railCss = css;
