import { request as overHttp } from "node:http";
import { request as overHttps } from "node:https";
import { isIP } from "node:net";
import { Problem } from "../../connect/src/problem";
import type { Folder } from "./folder";
import { Terminal } from "./terminal";

const SEQUENCES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[ -/]*[0-~])/g;
/** This computer only. Network addresses, documentation and proxy targets elsewhere never match. */
const ADDRESS = /(?<![\w=/&?])https?:\/\/(?:(?:[a-z0-9-]+\.)*localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\*)(?::\d{1,5})?(?![\w@-]|\.\w|:\w)(?:\/[^\s"'`<>()[\]{},|]*)?/gi;
/** Next.js, Astro, Nuxt and Vite each say so when one of them already serves this folder. */
const ALREADY = /\b(?:another|a nuxt)\b[^\n]*already running|\bfound another vite \w+ process for this project\b/i;
const NOT_THE_APP = /proxy|proxied|\btarget\b|forward|debugger|inspector|ECONNREFUSED|\berror\b|(?:\/\S*|:\d+)\s*(?:->|=>|→)/i;

type Found = { address: string; local: boolean; already: boolean };

const plain = (output: string) => output.replace(SEQUENCES, (sequence) => (sequence.endsWith("H") ? "\n" : /[CG]$/.test(sequence) ? " " : ""));

function usable(written: string): string | null {
  try {
    return new URL(written.replace(/[.;:!?]+$/, "").replace(/\/\/(0\.0\.0\.0|\[::\]|\*)/, "//localhost")).href;
  } catch {
    return null;
  }
}

function find(output: string): Found | null {
  let text = plain(output);
  const refused = ALREADY.exec(text);
  // What it printed before that is the address it wanted and didn't get.
  if (refused) text = text.slice(refused.index);
  let other: Found | null = null;
  for (const line of text.split(/[\r\n]+/)) {
    for (const match of line.matchAll(ADDRESS)) {
      const address = usable(match[0]);
      if (!address) continue;
      const local = /\blocal\b[\s:]*$/i.test(line.slice(0, match.index));
      const found = { address, local, already: Boolean(refused) };
      if (local) return found;
      // Vite calls it an error.
      if (ALREADY.test(line) || !NOT_THE_APP.test(line)) other ??= found;
    }
  }
  return other;
}

export function findAddress(output: string): string | null {
  return find(output)?.address ?? null;
}

/** Every address that the output calls Local, in order. */
export function localAddresses(output: string): string[] {
  return plain(output).split(/[\r\n]+/).flatMap((line) => [...line.matchAll(ADDRESS)]
    .filter((match) => /\blocal\b[\s:]*$/i.test(line.slice(0, match.index))).flatMap((match) => usable(match[0]) ?? []));
}

/** What a certificate this computer made for itself fails with. Something did answer. */
const OWN_CERTIFICATE = /^(DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID)$/;

export function answers(address: string, ms = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const url = new URL(address);
      const name = url.hostname.replace(/^\[|\]$/g, "");
      const local = /^((.+\.)?localhost|127\.0\.0\.1|::1)$/.test(name);
      const request = (url.protocol === "https:" ? overHttps : overHttp)({
        protocol: url.protocol,
        // Browsers know that shop.localhost is this computer. The Mac's own lookup does not.
        hostname: name.endsWith(".localhost") ? "localhost" : name,
        port: url.port,
        path: url.pathname + url.search,
        headers: { host: url.host, accept: "text/html" },
        servername: isIP(name) ? undefined : name,
        agent: false,
        signal: AbortSignal.timeout(ms),
      }, (response) => {
        resolve(true);
        response.destroy();
      });
      request.on("error", (error: NodeJS.ErrnoException) => resolve(local && OWN_CERTIFICATE.test(error.code ?? "")));
      request.end();
    } catch {
      resolve(false);
    }
  });
}

/** How long an address has to stay the one before it counts. A refusal to run twice follows the first address closely. */
const SETTLED = 1200;
/** Longer for one that isn't called Local, since the app itself may still be starting beside a helper of its own. */
const SETTLED_OTHER = 4000;
const PATIENCE = 60_000;
const INSTALL_PATIENCE = 10 * 60_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function watch(terminal: Terminal, patience: number): Promise<string | null> {
  const until = performance.now() + patience;
  let seen = "";
  let found = null as Found | null;
  let since = 0;
  for (;;) {
    const running = terminal.running;
    // A line still being written could end in half a port number.
    const written = running ? terminal.text.slice(0, terminal.text.lastIndexOf("\n") + 1) : terminal.text;
    if (written !== seen) {
      seen = written;
      const next: Found | null = find(written);
      // Many lines of logs can push the address out of what the terminal holds, and name others.
      if (next && (next.local || next.already || !found?.local)) {
        if (next.address !== found?.address) since = performance.now();
        found = next;
      }
    }
    // Once the program has ended, only one that was there before it can still be the app.
    if (!running) return found?.already && await answers(found.address, 10_000) ? found.address : null;
    const settled = found && performance.now() - since >= (found.local || found.already ? SETTLED : SETTLED_OTHER);
    if (found && settled && await answers(found.address, 5000) && terminal.running) return found.address;
    if (performance.now() > until) return null;
    await sleep(200);
  }
}

export function startApp(folder: Folder): { terminal: Terminal; address: Promise<string | null> } {
  if (!folder.run) throw new Problem("Studio found nothing to start in this folder.");
  // Create React App and others open the person's browser otherwise.
  const terminal = new Terminal({ command: folder.run.shell, cwd: folder.path, env: { BROWSER: "none" } });
  const installs = folder.run.command.includes(" install, then ");
  return { terminal, address: watch(terminal, installs ? INSTALL_PATIENCE : PATIENCE) };
}
