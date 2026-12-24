import { randomUUID } from "node:crypto";
import { CloudError } from "./edits";
import { cloudOptionSchema } from "./schema";
import type { CloudFrame, CloudOption } from "./types";
import type { CloudRecord } from "./store";

/** The agent supplies section labels, never arbitrary patches to the active
 * result. Recompose against the pinned source, then use the usual span checks. */
export function combineSections(base: CloudOption, donor: CloudOption, section: string): CloudOption {
  if (base.id === donor.id || ![base, donor].every((o) => o.edits.some((e) => e.section === section))) {
    throw new CloudError("Choose a shared section from a different idea.");
  }
  const controls: CloudOption["controls"] = [];
  const group = (option: CloudOption, take: boolean) => {
    const ids = new Map<string, string>();
    return option.edits
      .filter((e) => (e.section === section) === take)
      .map((edit) => ({
        ...edit,
        replace: edit.replace.replace(/\{\{([A-Za-z0-9_-]+)\}\}/g, (_, key: string) => {
          if (!ids.has(key)) {
            const control = option.controls.find((c) => c.id === key);
            if (!control) throw new CloudError("Missing section control.");
            const id = "mix_" + controls.length;
            ids.set(key, id);
            controls.push({ ...control, id });
          }
          return "{{" + ids.get(key) + "}}";
        }),
      }));
  };
  const combined = cloudOptionSchema.safeParse({
    id: randomUUID(),
    title: (base.title + " + " + section).slice(0, 100),
    summary: "Using " + section + " from " + donor.title + " in " + base.title + ".",
    edits: [...group(base, false), ...group(donor, true)],
    controls,
  });
  if (!combined.success)
    throw new CloudError("These sections need too many changes. Ask your agent to simplify.");
  return combined.data;
}

// The server creates every thumbnail from runner pixels. Clients may never
// supply an image in a capture request or use a thumbnail as verification.
export async function thumbnail(frame: CloudFrame, small = false) {
  const prefix = "data:image/png;base64,";
  if (!frame.image.startsWith(prefix)) return;
  const source = Buffer.from(frame.image.slice(prefix.length), "base64");
  if (!source.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return;
  const sharp = (await import("sharp")).default;
  const bytes = await sharp(source, { limitInputPixels: 1280 * 800 })
    .resize(small ? 192 : 480, small ? 120 : 300, { fit: "inside" })
    .jpeg({ quality: small ? 56 : 78 })
    .toBuffer();
  if (bytes.length <= (small ? 16000 : 42000)) return "data:image/jpeg;base64," + bytes.toString("base64");
}

// Only share reduced previews with the signed-in owner. Limit decoded pixels,
// stored bytes and count. The original verified frame never uses this thumbnail.
export async function rememberFrame(record: CloudRecord, frame: CloudFrame) {
  const { activeId, scope } = record.session;
  if (scope !== "screen") return;
  const previous = record.previews?.filter((p) => p.optionId !== activeId) ?? [];
  record.previews = previous;
  try {
    const image = await thumbnail(frame);
    if (image) record.previews = [...previous.slice(-5), { optionId: activeId, image }];
  } catch {
    // An unsupported thumbnail must not prevent a verified render or a save.
  }
}
