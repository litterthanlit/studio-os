/**
 * Studio's editor tools for a chat app on this computer, over one app's folder. No sign-in, website or database.
 * The chat app starts it with --serve. Run by hand, it prints what to give the chat app.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { componentInstructions, editorInstructions, registerEditorTools } from "../../lib/agent/mcp-editor-tools";
import type { StudioOsMcpContext } from "../../lib/agent/mcp-tool-registry";
import { fileStore } from "../../lib/editor/files";
import { DesignError, designRequest, designSession, type DesignStore } from "../../lib/editor/session";
import { folderWorkshop } from "../../lib/editor/source/folder";
import { pages } from "../../lib/editor/workshop";

const git = (cwd: string, ...command: string[]) => {
  try { return execFileSync("git", command, { cwd, stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || null; } catch { return null; }
};

/** The same tools and rules as the hosted Studio, with a folder where the database and the sandbox would be. */
export function localServer(app: string, store: DesignStore & { key: string } = fileStore(realpathSync(app))) {
  const folder = realpathSync(app);
  const top = git(folder, "rev-parse", "--show-toplevel");
  const code = {
    pages: pages(),
    workshop: folderWorkshop({ folder, root: top ? relative(realpathSync(top), folder).split(sep).join("/") : "", commit: () => git(folder, "rev-parse", "HEAD") }),
  };
  const server = new McpServer({ name: "studio-os", version: "1.0.0" }, { instructions: `${editorInstructions}\n${componentInstructions}` });
  const text = (it: unknown) => [{ type: "text" as const, text: JSON.stringify(it, null, 2) }];
  registerEditorTools(server, {
    components: { key: store.key },
    resolveProjectId: () => "this-computer",
    async callStudioApi<T>(_: StudioOsMcpContext, __: string, body: unknown) {
      const input = designRequest.safeParse(body);
      if (!input.success) throw new Error(`${input.error.issues[0]?.path.join(".")}: ${input.error.issues[0]?.message}`);
      try { return await designSession(store, input.data, { code }) as T; }
      catch (error) {
        if (input.data.action === "page" && error instanceof DesignError && error.conflict)
          return { conflict: error.conflict } as T;
        throw error;
      }
    },
    async withContext(_, run) {
      try { return { content: text(await run({ apiBase: "", headers: {} } as StudioOsMcpContext)) }; }
      catch (error) { return { content: text({ error: (error as Error).message }), isError: true as const }; }
    },
  });
  return server;
}

/** Absolute paths throughout, because a desktop app starts this with neither a shell nor a working folder. */
export function launch(folder: string) {
  const [here, repo] = [fileURLToPath(import.meta.url), fileURLToPath(new URL("../..", import.meta.url))];
  const tsx = createRequire(import.meta.url).resolve("tsx/cli");
  return { command: process.execPath, args: [tsx, "--conditions=import", "--tsconfig", resolve(repo, "tsconfig.json"), here, "--serve", realpathSync(folder)] };
}

async function main() {
  const args = process.argv.slice(2);
  const serve = args[0] === "--serve" && args.shift();
  const [folder] = args;
  if (!folder) {
    console.error("Edit your own components inside a chat app on this computer.\n\n  npm run editor:chat -- <app folder>");
    process.exitCode = 1;
  } else if (serve) {
    // The chat app reads stdout as messages, so anything a build prints goes to its log.
    console.log = console.info = console.warn = console.error;
    await localServer(folder).connect(new StdioServerTransport());
  } else {
    readFileSync(resolve(folder, "package.json"));
    console.log(`In Claude Desktop, open Settings, Developer, Edit Config. Add this and restart Claude:

${JSON.stringify({ mcpServers: { "studio-local": launch(folder) } }, null, 2)}

Then ask Claude to open one of your components in Studio.
Edits are kept in ~/.studio-os. Your code changes only when you press Write to my files.`);
  }
}
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) main().catch((error: Error) => { console.error(error.message); process.exit(1); });
