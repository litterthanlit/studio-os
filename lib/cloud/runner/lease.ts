import { createHmac, timingSafeEqual } from "node:crypto";
import type { Sandbox } from "@vercel/sandbox";
import { z } from "zod";

// Provider teardown can take several seconds after the VM has stopped.
// This only bounds the wait for acknowledgement. The VM deadline is fixed.
export const sandboxStopMs = 15_000;

// Stored only on the private server record, outside the session that a browser
// or coding agent can see. Neither the VM nor project receives this ticket.
const ticket = z.strictObject({
  version: z.literal(1),
  scope: z.string().length(64),
  name: z.string().min(1).max(256),
  sessionId: z.string().min(1).max(256),
  expiresAt: z.number().int(),
  paths: z.array(z.string().max(512)).max(8),
});
export type Lease = z.infer<typeof ticket>;
type Get = (params: { name: string; resume: false; signal: AbortSignal }) =>
  Promise<Pick<Sandbox, "name" | "persistent" | "currentSession" | "stop">>;

export function privatePool(owner: string, key: string, get: Get) {
  function sign(data: string) {
    return createHmac("sha256", key).update(JSON.stringify(["studio-edit-v1", owner, data])).digest();
  }

  function seal(lease: Lease) {
    const payload = Buffer.from(JSON.stringify(ticket.parse(lease))).toString("base64url");
    return payload + "." + sign(payload).toString("base64url");
  }

  function read(input: string) {
    const [payload, mac, extra] = input.split(".");
    if (!payload || !mac || extra !== undefined) return;
    const bytes = Buffer.from(mac, "base64url");
    if (bytes.length !== 32 || !timingSafeEqual(bytes, sign(payload))) return;
    return ticket.parse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  }

  function valid(input: string, scope: string) {
    const lease = read(input);
    return lease?.scope === scope && lease.expiresAt > Date.now() + 20_000 ? lease : undefined;
  }

  // Never resume a stopped VM, create on a cache miss, or transfer to a
  // replacement VM with the same name. Bad state consumes the old ticket.
  async function lookup(lease: Lease, signal: AbortSignal) {
    const vm = await get({ name: lease.name, resume: false, signal });
    const session = vm.currentSession();
    if (vm.name !== lease.name || vm.persistent !== false || session.sessionId !== lease.sessionId ||
        session.status !== "running" || session.routes.length || session.networkPolicy !== "deny-all")
      throw new Error("Unconfirmed warm session");
    return vm;
  }

  async function release(input: string) {
    const lease = read(input);
    if (!lease || lease.expiresAt <= Date.now()) return;
    const vm = await lookup(lease, AbortSignal.timeout(6000));
    await vm.currentSession().stop({ signal: AbortSignal.timeout(sandboxStopMs) });
  }

  return { seal, valid, lookup, release };
}

export type PrivatePool = ReturnType<typeof privatePool>;
