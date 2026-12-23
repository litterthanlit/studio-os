import type { CloudOption, CloudSession } from "./types";
import { cloudSession, type CloudServices } from "./session";
import { sameLink } from "./store";
import { CloudError } from "./edits";
import { randomUUID } from "node:crypto";
import { withSharedPins } from "./annotations";

/** Only a separately authorized provider can invoke this server-side consumer.
 * There is intentionally no default paid provider or userless HTTP endpoint.
 * Provider must deduplicate by jobId and enforce the authorized budget. */
export interface AuthorizedWorker {
  authorized(jobId: string, session: CloudSession): Promise<boolean>;
  generate(input: { jobId: string; session: CloudSession; signal: AbortSignal }): Promise<CloudOption[]>;
}

export async function runWorker(
  services: CloudServices,
  provider: AuthorizedWorker,
  request: { sessionId: string; jobId: string; revision: number },
  signal: AbortSignal,
) {
  const { store } = services;
  const { record, link } = await store.read(request.sessionId);
  if (
    !record ||
    services.role !== "agent" ||
    !sameLink(record.link, link) ||
    record.session.projectId !== services.projectId ||
    !record.session.selection ||
    record.session.dismissed ||
    record.session.status !== "waiting_for_agent" ||
    record.session.approval ||
    !record.session.consented ||
    !(await provider.authorized(request.jobId, withSharedPins(record.session)))
  ) {
    throw new CloudError("A separate worker authorization is required.", 403);
  }
  const old = record.worker;
  if (old && old.expiresAt > Date.now()) throw new CloudError("Worker is already running.", 409);
  if (
    old
      ? old.id !== request.jobId ||
        old.baseRevision !== request.revision ||
        old.claimRevision !== record.session.revision
      : record.session.revision !== request.revision
  ) {
    throw new CloudError("Worker request expired.", 409);
  }
  signal.throwIfAborted();
  const token = randomUUID();
  const expected = record.session.revision;
  const claimed = structuredClone(record);
  claimed.worker = {
    id: request.jobId,
    token,
    expiresAt: Date.now() + 120000,
    baseRevision: request.revision,
    claimRevision: expected + 1,
  };
  claimed.session.revision++;
  await store.write({ record: claimed, expected });
  const stop = AbortSignal.any([signal, AbortSignal.timeout(115000)]);
  const options = await provider.generate({
    jobId: request.jobId,
    session: structuredClone(withSharedPins(record.session)),
    signal: stop,
  });
  const current = await store.read(request.sessionId);
  stop.throwIfAborted();
  if (
    current.record?.worker?.token !== token ||
    current.record.worker.expiresAt < Date.now() ||
    !sameLink(link, current.link) ||
    !(await provider.authorized(request.jobId, withSharedPins(current.record.session)))
  ) {
    throw new CloudError("Worker authorization changed.", 409);
  }
  return cloudSession(services, {
    projectId: services.projectId,
    sessionId: request.sessionId,
    action: "submit",
    revision: expected + 1,
    options,
  });
}
