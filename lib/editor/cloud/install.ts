// Only the server and Convex exchange these records. A receipt is produced
// before any project source or executable has entered the sandbox.
export type InstallReceipt = {
  runtime: string;
  sha256: string;
  bytes: number;
};
export type InstallSlot = { drive: string; ready?: InstallReceipt };
export interface InstallStore {
  reserve(key: string): Promise<InstallSlot | null>;
  finish(drive: string, receipt?: InstallReceipt): Promise<void>;
}

export const driveName = /^studio-deps-[a-f0-9]{32}$/;
export const maxArchiveBytes = 384 * 2 ** 20;
export const installLifetime = 24 * 60 * 60_000;

// Convex schedules deletion. Only the web server has the project's OIDC
// identity. Authorize one short-lived deletion without sending a service key.
export async function deletionHeader(drive: string, time: number, secret: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const body = "delete-install-v1." + drive + "." + time;
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return "Bearer " + body + "." + Array.from(new Uint8Array(mac), b => b.toString(16).padStart(2, "0")).join("");
}
