import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { LoadPage } from "@/app/canvas-v1/components/SavedScreen";
import type { Recent } from "@/lib/editor/cloud/session";
import type { Post } from "./Workshop";
import styles from "./workshop.module.css";

const SavedScreen = dynamic(() => import("@/app/canvas-v1/components/SavedScreen"), { ssr: false });

/** Pictures of the app's pages, by path. */
export type Pictures = ReadonlyMap<string, string>;

/** The page as they left it, for one that has no picture or has changed since. */
export type Saved = { projectId: string; post: Post; design: Recent };
function Latest({ projectId, post, design: { designId } }: Saved) {
  const [width, measure] = useState(0);
  const card = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const watch = new ResizeObserver(([it]) => measure(it.contentRect.width));
    watch.observe(card.current!);
    return () => watch.disconnect();
  }, []);
  const load = useCallback<LoadPage>((signal, more) => post({ action: "page", projectId, designId, ...more }, signal), [post, projectId, designId]);
  return <span className={styles.latest} ref={card}>
    {!!width && <SavedScreen width={width} height={width * 10 / 16} load={load} />}
  </span>;
}

/** The captured page, and the work saved on it when that looks different by now. */
export function Picture({ image, saved }: { image?: string; saved?: Saved }) {
  return <span className={styles.picture} aria-hidden>
    {/* eslint-disable-next-line @next/next/no-img-element -- A capture from the project's own storage, already the right size. */}
    {image && <img src={image} alt="" decoding="async" draggable={false} />}
    {saved && (saved.design.edited || !image) && <Latest key={saved.design.designId + saved.design.updatedAt} {...saved} />}
  </span>;
}
