import { gzipSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  tarball,
  verifyPackage,
} from "../../../scripts/cold-preview/locks.mjs";
import { inventoryAnalysis } from "../analyzer/validated-analysis";
import type { PreparationPhase } from "../component-preparation-client";
import type { withPreviewSandbox } from "./transport";

const MiB = 1024 * 1024;
const hash = z.string().regex(/^[0-9a-f]{64}$/);
export const repository = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i);
export const revision = z.string().regex(/^[0-9a-f]{40}$/);
const pathPattern =
  /^(?!\/)(?!.*(?:^|\/)(?:\.{1,2}|node_modules|\.git)(?:\/|$))[^\\\0\r\n]+$/;
const relative = z.string().max(800).regex(pathPattern);
const root = z.union([z.literal(""), relative]);
export const target = z.object({
  repoKey: repository,
  baseSha: revision,
  modulePath: relative.regex(/\.[jt]sx?$/),
  exportName: z.string().regex(/^[a-zA-Z_$][\w$]{0,119}$/),
  packageRoot: root,
});
export type BuildTarget = z.infer<typeof target>;
const result = target.extend({
  analysis: inventoryAnalysis.optional(),
  files: z
    .array(z.object({ path: relative, content: z.string() }))
    .min(1)
    .max(128),
  html: z
    .string()
    .startsWith("<!doctype html>")
    .includes('id="studio-preview-state"'),
  lockSha256: hash,
  approximateTheme: z
    .object({ missing: relative, inferred: relative })
    .optional(),
});
export type BuiltComponent = z.infer<typeof result>;
const dependencyPlan = z.object({
  lockSha256: hash,
  importer: z.string(),
  manager: z.enum(["npm", "pnpm"]),
  packages: z
    .array(
      z.object({
        name: z.string().max(214),
        version: z.string().max(120),
        integrity: z.string().max(120),
      }),
    )
    .min(1)
    .max(256),
});
export type PreparedBytes = { payload: ArrayBuffer; lockSha256: string };
type BuildDeps = {
  withSandbox: typeof withPreviewSandbox;
  request: typeof fetch;
  progress: (phase: PreparationPhase) => Promise<void>;
};

async function readLimited(response: Response, limit: number, code: string) {
  if (!response.ok || !response.body) throw new Error(code);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    if (Number(response.headers.get("content-length")) > limit)
      throw new Error("RESULT_TOO_LARGE");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw new Error("RESULT_TOO_LARGE");
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// GitHub issues a temporary codeload URL. Only the API request carries the
// installation token. Never return the signed redirect or pass it to the VM.
export async function fetchPinnedArchive(
  input: BuildTarget,
  token: string | null,
  request: typeof fetch,
) {
  const { repoKey, baseSha } = target.parse(input);
  const opts = {
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  } as const;
  const response = await request(
    "https://api.github.com/repos/" + repoKey + "/tarball/" + baseSha,
    {
      ...opts,
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "StudioOS-Component-Preview",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
    },
  );
  const location = response.headers.get("location");
  if (response.status === 404 || response.status === 422)
    throw new Error("REVISION_UNAVAILABLE");
  if (response.status !== 302 || !location)
    throw new Error("ARCHIVE_UNAVAILABLE");
  const url = new URL(location);
  const parts = url.pathname.split("/");
  if (
    url.origin !== "https://codeload.github.com" ||
    url.username ||
    url.password ||
    parts.slice(1, 3).join("/").toLowerCase() !== repoKey.toLowerCase() ||
    parts.at(-1) !== baseSha
  )
    throw new Error("INVALID_ARCHIVE");
  return readLimited(
    await request(url, opts),
    128 * MiB,
    "ARCHIVE_UNAVAILABLE",
  );
}

function validateResult(input: BuildTarget, lockSha256: string, bytes: Buffer) {
  const parsed = result.safeParse(JSON.parse(bytes.toString("utf8")));
  if (!parsed.success) throw new Error("INVALID_RESULT");
  const output = parsed.data;
  if (
    (output.analysis && (
      output.analysis.repoKey !== output.repoKey ||
      output.analysis.commitSha !== output.baseSha ||
      output.analysis.packageRoot !== output.packageRoot ||
      output.analysis.modulePath !== output.modulePath ||
      output.analysis.exportName !== output.exportName
    )) ||
    output.repoKey !== input.repoKey ||
    output.baseSha !== input.baseSha ||
    output.exportName !== input.exportName ||
    output.modulePath !== input.modulePath ||
    output.lockSha256 !== lockSha256 ||
    (input.packageRoot && output.packageRoot !== input.packageRoot) ||
    (output.packageRoot &&
      !input.modulePath.startsWith(output.packageRoot + "/")) ||
    !output.files.some((f) => f.path === input.modulePath) ||
    new Set(output.files.map((f) => f.path)).size !== output.files.length ||
    output.files.some((f) => !/\.(?:[mc]?[jt]sx?|css|json)$/i.test(f.path)) ||
    Buffer.byteLength(output.html) > 3 * MiB
  )
    throw new Error("INVALID_RESULT");
  return output;
}
export function unpackPrepared(
  input: BuildTarget,
  stored: PreparedBytes,
): BuiltComponent {
  const decoded = gunzipSync(new Uint8Array(stored.payload), {
    maxOutputLength: 4 * MiB,
  });
  return validateResult(input, stored.lockSha256, decoded);
}

export async function buildHostedComponent(
  input: BuildTarget,
  token: string | null,
  { request, withSandbox, progress }: BuildDeps,
): Promise<PreparedBytes> {
  const pinned = target.parse(input);
  const archive = await fetchPinnedArchive(pinned, token, request);
  await progress("discovering");
  return withSandbox(async (vm) => {
    await vm.write("input.json", Buffer.from(JSON.stringify(pinned)));
    await vm.write("source.tar.gz", archive);
    await vm.run("plan");
    const plan = dependencyPlan.safeParse(
      JSON.parse((await vm.read("plan.json", 256 * 1024)).toString()),
    );
    if (!plan.success) throw new Error("PACKAGE_UNSUPPORTED");
    // The guest only proposes names, exact versions and digests. The parent
    // determines every destination, protocol and hostname before any I/O.
    const { packages, lockSha256 } = plan.data;
    let urls: string[];
    try {
      urls = packages.map(tarball);
    } catch {
      throw new Error("PACKAGE_UNSUPPORTED");
    }
    if (new Set(packages.map((p) => p.name)).size !== packages.length)
      throw new Error("PACKAGE_UNSUPPORTED");
    await progress("downloading");
    let total = 0;
    const signal = AbortSignal.timeout(75000);
    for (let i = 0; i < urls.length; i += 6) {
      const group = await Promise.allSettled(
        urls.slice(i, i + 6).map(async (url, j) => {
          const res = await request(url, {
            cache: "no-store",
            redirect: "manual",
            signal,
          });
          const data = await readLimited(res, 32 * MiB, "PACKAGE_UNAVAILABLE");
          total += data.length;
          if (total > 160 * MiB) throw new Error("RESULT_TOO_LARGE");
          try {
            verifyPackage(data, packages[i + j]);
          } catch {
            throw new Error("INTEGRITY_MISMATCH");
          }
          await vm.write("packages/" + (i + j) + ".tgz", data);
        }),
      );
      for (const item of group)
        if (item.status === "rejected") throw item.reason;
    }
    await progress("building");
    await vm.run("build");
    const bytes = await vm.read("result.json", 4 * MiB);
    validateResult(pinned, lockSha256, bytes);
    const compressed = gzipSync(bytes);
    if (compressed.length > 850000) throw new Error("RESULT_TOO_LARGE");
    return { payload: Uint8Array.from(compressed).buffer, lockSha256 };
  });
}
