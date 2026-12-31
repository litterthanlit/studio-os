import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { unpackEditor } from "../../lib/cloud/github";

export type ScreenCase = {
  repo: string; commit: string; file: string; route?: string; selector: string; text: string;
  root?: string; tree?: string; layout?: string;
};

// Fixed public source only. The optional local mirror is read via git archive,
// never from a working tree. No site, account, fork or GitHub token required.
export const apps: ScreenCase[] = [
  { repo: "imrajeevnayan/weather-forecast-application", commit: "14efcfb0a7d7099324c66161c147380058ed8c68",
    file: "src/App.tsx", route: "/", selector: "h1", text: "Weather Forecast" },
  { repo: "Kitchvx/nkitch", commit: "97c538e69c368afa081943b5a06a21f7db5b94d6",
    file: "src/app/about/page.tsx", route: "/about", selector: "h1", text: "About Me", layout: "footer" },
  { repo: "DevAdeelAhmad/simple-portfolio", commit: "47d0e9ddce6063e6f1b14cfb5213df11ae223a80",
    file: "app/page.tsx", route: "/", selector: "main h1", text: "Home" },
  { repo: "djvelimir/demo-spa-react-vite", commit: "dfefcb462e5465cb2e96d29f1b92e54e5ac44e76",
    file: "src/views/AboutView.tsx", selector: "h1", text: "Master Cleanse Reliac Heirloom" },
  { repo: "vercel/turborepo", commit: "5398129dc4d246e3bcadab0a606509a68a35e168",
    tree: "examples/with-npm", root: "apps/web", file: "app/page.tsx", route: "/",
    selector: "p:has(code)", text: "examples/basic web" },
  { repo: "DevStuffzz/React-Weather-App", commit: "9decc17f5e1eb28dfcfb9d9466268a5d0935acc0",
    file: "src/pages/Dashboard.tsx", route: "/Dashboard", selector: "h1", text: "Weather Dashboard" },
];

export async function checkout({ repo, commit, tree, root = "" }: ScreenCase) {
  const local = process.env.STUDIO_JOURNEY_REPOS;
  const cwd = local ? join(local, repo.split("/")[1]) : mkdtempSync(join(tmpdir(), "studio-journey-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, timeout: 120_000, maxBuffer: 40_000_000 });
  try {
    if (!local) {
      git("init", "--quiet");
      git("fetch", "--quiet", "--depth=1", "https://github.com/" + repo + ".git", commit);
    }
    const archive = git("archive", "--prefix=repo/", "--format=tar.gz", tree ? commit + ":" + tree : commit);
    return await unpackEditor(Readable.from([archive]), root);
  } finally { if (!local) rmSync(cwd, { force: true, recursive: true }); }
}
