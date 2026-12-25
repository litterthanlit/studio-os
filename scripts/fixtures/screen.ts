import { spawn } from "node:child_process";

/**
 * On Linux, gives this proof a screen of its own. Proofs run side by side, and two windows on one screen take the keyboard from each other.
 * Says why when it can't.
 */
export async function ownScreen(): Promise<string> {
  if (process.platform !== "linux") return "";
  const screen = spawn("Xvfb", ["-displayfd", "1", "-screen", "0", "1280x1024x24", "-nolisten", "tcp", "-noreset"], { stdio: ["ignore", "pipe", "ignore"] });
  process.once("exit", () => screen.kill());
  const number = await new Promise<string>((resolve) => {
    screen.once("error", () => resolve(""));
    screen.once("exit", () => resolve(""));
    // The number and the end of its line come separately. A pipe closed between the two ends Xvfb.
    let line = "";
    screen.stdout.on("data", (part) => { line += part; if (line.endsWith("\n")) resolve(line.trim()); });
  });
  if (!number) return "Xvfb isn’t installed or didn’t start";
  screen.stdout.destroy();
  screen.unref();
  process.env.DISPLAY = `:${number}`;
  return "";
}
