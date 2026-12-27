import { z } from "zod";
import type { EditorSelection } from "./host";

/** What the agent can ask for. Every document kind answers the same words. */
const part = z.string().min(1).max(200).describe("A part id from read_open_design, exactly as returned.");
const variant = z.string().min(1).max(64).optional().describe("A variant id. Omit for the one on screen.");
export const opSchema = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("style"), part, variant,
    set: z.record(z.string().max(40), z.unknown())
      .describe("Changed properties only, for example {\"padding\": 24, \"background\": \"#E3EBFF\"}. Sizes are px. null returns a property to the original."),
  }).strict(),
  z.object({ op: z.literal("text"), part, variant, text: z.string().max(2000).nullable().describe("null returns the words to the original.") }).strict(),
  z.object({
    op: z.literal("layout"), variant,
    order: z.array(z.string().max(64)).max(24).optional(),
    gap: z.number().min(0).max(120).optional(),
    columns: z.number().int().min(1).max(4).optional(),
  }).strict(),
  z.object({ op: z.literal("variant"), id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), name: z.string().max(60), from: variant }).strict(),
]);
export type Op = z.infer<typeof opSchema>;

export type Refusal = { op: Op; why: string };

export interface DocumentKind<Doc> {
  title: string;
  create(): Doc;
  /** Throws when saved or incoming data is not a document this editor can open. */
  parse(value: unknown): Doc;
  applyOps(doc: Doc, ops: readonly Op[]): { doc: Doc; refused: Refusal[] };
  /** Parts, current values and what differs from the original. The agent reads this. */
  describe(doc: Doc, selection: EditorSelection | null): unknown;
  /** One short line per change, for a person or for chat context. */
  changes(doc: Doc): string[];
  /** Two paths can hold the same visible property. This gives both one name. */
  property(path: string[]): string[];
  /** Paths that would hide a value saved at this one. */
  hiding(path: string[]): string[][];
  /** Name the thing a path points at, such as "Recipient padding". */
  name(doc: Doc, path: readonly string[]): string;
}
