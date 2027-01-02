import type { Why } from "./locked";

type Tool = "pnpm" | "Yarn" | "Bun";
const again = (tool: Tool, file: string) => "Ask the developer to run " + tool.toLowerCase() + " install and commit " + file + ", then open this project again.";
const files = { pnpm: "pnpm-lock.yaml", Yarn: "yarn.lock", Bun: "bun.lock" };
const unreadable = (tool: Tool) => "Studio can’t read this app’s " + files[tool] + ". " + again(tool, "the file");

/** Why Studio can't install an app that pnpm, Yarn or Bun installs. */
export const refusals = {
  binary: "Studio can’t read bun.lockb. Ask the developer to run bun install --save-text-lockfile and commit bun.lock, then open this project again.",
  oldYarn: "This app’s yarn.lock comes from Yarn 2 or 3, and Studio can only check the packages of Yarn 1 and Yarn 4. Ask the developer to move to Yarn 4, then open this project again.",
  unreadable: { pnpm: unreadable("pnpm"), Yarn: unreadable("Yarn"), Bun: unreadable("Bun") },
  tooManyPackages: "This app uses more packages than Studio can install. Import a smaller app folder.",
  gaps: {
    missing: (name, tool) => "This app’s " + files[tool] + " is missing " + name + ". " + again(tool, "the file"),
    outdated: (name, tool) => "This app’s " + files[tool] + " was written before " + name + " changed in package.json. " + again(tool, "the file"),
    private: name => "This app installs a package that isn’t on the public npm registry: " + name + ".",
    unchecked: name => "This app installs a package without a checksum: " + name + ".",
    folder: name => "This app installs another folder that the workspaces don’t name: " + name + ".",
  } satisfies Record<Why, (name: string, tool: Tool) => string>,
};
