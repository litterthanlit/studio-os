import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";

function tar(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const header = Buffer.alloc(512);
    const write = (value: string, at: number) => header.write(value, at, "latin1");
    write(name, 0);
    write(name.endsWith(".js") ? "0000755\0" : "0000644\0", 100);
    write("0000000\0".repeat(2), 108);
    write(`${data.length.toString(8).padStart(11, "0")}\0`, 124);
    write("00000000000\0", 136);
    write("        0", 148);
    write("ustar\x0000", 257);
    write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

/**
 * Packs packages/connect so npx can run it from Studio's own address.
 * npx keeps the copy it downloaded for an address, so every build gets a new one.
 */
export async function buildHelper(root: string): Promise<string> {
  // A development package. next.config.ts loads this file in production too.
  const { buildSync } = await import("esbuild");
  const source = path.join(root, "packages", "connect");
  const { version, dependencies, engines } = JSON.parse(readFileSync(path.join(source, "package.json"), "utf8"));
  const cli = buildSync({
    entryPoints: [path.join(source, "src", "cli.ts")], bundle: true, platform: "node", format: "cjs", target: "node20",
    external: ["playwright-core"], write: false,
  }).outputFiles[0]!.text;
  const archive = tar({
    "package/package.json": JSON.stringify({ name: "studio-os", version, bin: { "studio-os": "cli.js" }, engines, dependencies }),
    "package/cli.js": cli,
  });
  const build = createHash("sha256").update(archive).digest("hex").slice(0, 12);
  const folder = path.join(root, "public", "helper");
  const file = path.join(folder, `${build}.tgz`);
  if (!existsSync(file)) {
    mkdirSync(folder, { recursive: true });
    // Next loads its config in several processes at once.
    writeFileSync(`${file}.${process.pid}`, gzipSync(archive));
    renameSync(`${file}.${process.pid}`, file);
  }
  return build;
}
