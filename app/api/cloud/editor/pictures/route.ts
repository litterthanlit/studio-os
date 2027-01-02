import type { NextRequest } from "next/server";
import { editorRoute } from "@/lib/editor/http";
import { pictures } from "@/lib/editor/picture";
import { DesignError } from "@/lib/editor/session";
import { claimCaptureSlot } from "@/lib/repo/capture-pages";

export const maxDuration = 120;

/** Apart from the editor's own address, so that opening a page never waits for a browser to be unpacked. */
export async function POST(req: NextRequest) {
  return editorRoute(req, { pictures: owner => async (...asked) => {
    if (process.env.STUDIO_OS_DISABLE_SCREENSHOT === "true") throw new DesignError("This Studio can’t take pictures of pages.", 503);
    const slot = claimCaptureSlot(owner);
    if (!slot.ok) throw new DesignError(slot.error, slot.status);
    try { return await pictures(...asked); }
    finally { slot.release(); }
  } });
}
