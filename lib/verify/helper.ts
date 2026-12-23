import { helperPort, type HelperMessage, type PictureRequest } from "@/packages/connect/src/protocol";
import { validateCapture, type CaptureMetadata } from "./approval";

export const DEFAULT_ORIGIN = "https://studio-os.io";

/** Runs the helper from Studio's own address. npm 12 needs to be told that this one address is allowed. */
function command(origin: string, args: string) {
  return `npx --allow-remote=root -y ${origin}/helper/${process.env.STUDIO_HELPER_BUILD}.tgz ${args}`;
}

// An agent can choose an idea's address. Only characters that a shell leaves alone inside double quotes may reach the command.
export const safeAddress = (address = "") => /^https?:[\w\-.~:/?#[\]@&=+,;]+$/.test(address) ? address : undefined;

const inTheApp = (what: "look" | "ideas") => (origin: string, projectId: string, address?: string) =>
  command(origin, `${what} "${safeAddress(address) ?? "http://localhost:3000"}" --project ${projectId}${origin === DEFAULT_ORIGIN ? "" : ` --url ${origin}`}`);

/** Opens the running app in a window that Studio can take pictures of. */
export const openAppCommand = inTheApp("look");

/** Opens the running app so the builder can point at a part of it and try ideas there. */
export const tryIdeasCommand = inTheApp("ideas");

export const tryIdeasMessage = (command: string) =>
  "I want to try ideas in my running app. Start the app if it isn’t running. Then run this from the app’s repo on my computer, with the app’s address in place of http://localhost:3000. " +
  `Do what it prints. Run it again without the address after each step, until I say I’m done.\n${command}`;

/** Saves a picture as files, for a computer or browser where the window does not work. */
export const saveFilesCommand = (origin: string, { width, height, stateKey }: Pick<CaptureMetadata, "width" | "height"> & { stateKey?: string }) =>
  command(origin, `capture ${stateKey ? `--state-key ${stateKey} ` : ""}--viewport ${width}x${height}`);

/** Asks the agent to run an idea that has no address of its own, so it can be pictured before it is approved. */
export const runIdeaMessage = ({ projectId, idea, command }: { projectId: string; idea: { id: string; kind: string; name: string }; command: string }) =>
  `I picked “${idea.name}” in Studio OS and need a picture of it before I approve it. Studio OS project ${projectId}, canvas item ${idea.id}.\n` +
  `Read it with ${idea.kind === "code" ? "get_code" : "get_screen_design"}. Serve it on my computer as a page of its own, exactly as it is, and leave my app unchanged. ` +
  `Then run this with its address in place of http://localhost:3000.\n${command}`;

export class HelperNotRunning extends Error {}

/**
 * Asks the helper on this computer for a picture of the running app.
 * Browsers restrict requests from a website to this computer, but not a small window the person opened.
 * Call this from a click, or the browser blocks the window.
 */
export async function takePicture(
  project: string, wanted: Omit<PictureRequest, "project">, wait = { answer: 1500, picture: 45_000 },
): Promise<{ png: ArrayBuffer; metadata: CaptureMetadata }> {
  const origin = `http://127.0.0.1:${helperPort(project)}`;
  const left = Math.round(window.screenX + (window.outerWidth - 360) / 2);
  const top = Math.round(window.screenY + (window.outerHeight - 160) / 2);
  const popup = window.open(`${origin}/`, "studio-os-helper", `popup,width=360,height=160,left=${left},top=${top}`);
  if (!popup) throw new Error("Your browser blocked the small window Studio needs. Allow pop-ups for this site, then try again.");
  const { width, height, scrollX, scrollY, stateKey } = wanted;
  const request: PictureRequest = { project, width, height, scrollX, scrollY, stateKey };
  const stop = new AbortController();
  try {
    const { png, metadata } = await new Promise<Extract<HelperMessage, { helper: "picture" }>>((resolve, reject) => {
      const giveUp = () => reject(new Error("Your app took too long to answer. Try again."));
      let timer = setTimeout(() => reject(new HelperNotRunning()), wait.answer);
      const closed = setInterval(() => {
        if (popup.closed) reject(new Error("The small window closed before the picture was ready. Try again."));
      }, 250);
      stop.signal.addEventListener("abort", () => { clearTimeout(timer); clearInterval(closed); });
      window.addEventListener("message", ({ source, origin: from, data }: MessageEvent<HelperMessage>) => {
        if (source !== popup || from !== origin) return;
        if (data.helper === "ready") {
          clearTimeout(timer);
          timer = setTimeout(giveUp, wait.picture);
          popup.postMessage(request, origin);
        } else if (data.helper === "problem") reject(new Error(String(data.message).slice(0, 300)));
        else if (data.helper === "closed") reject(new HelperNotRunning());
        else if (data.helper === "picture") resolve(data);
      }, { signal: stop.signal });
    });
    await validateCapture(png, metadata).catch(() => { throw new Error("The picture did not arrive whole. Try again."); });
    return { png, metadata };
  } finally {
    stop.abort();
    popup.close();
  }
}
