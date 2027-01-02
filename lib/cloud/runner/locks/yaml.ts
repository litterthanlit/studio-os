import { FAILSAFE_SCHEMA, loadAll } from "js-yaml";
import { z } from "zod";

/** Every value stays text, so a version such as 1.10 isn't read as a number. pnpm can write a part about itself first. */
export const readYaml = (bytes: Uint8Array) => loadAll(Buffer.from(bytes).toString("utf8"), undefined, { schema: FAILSAFE_SCHEMA }).at(-1);

const text = z.string();
export const texts = z.record(z.string(), text).catch({});
export const list = z.union([text.transform(it => [it]), z.array(text)]).optional().catch(undefined);
const truth = z.union([z.boolean(), text.transform(it => it === "true")]);
export const optionals = z.record(z.string(), z.object({ optional: truth.optional() }).catch({})).optional().catch(undefined);
