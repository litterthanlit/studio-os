import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { pageTitle } from "@/lib/editor/cloud/pages";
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

/** The captured page. Without one, a blank page holds the place, and the name under it says which it is. */
export function Picture({ route, pictures, className, saved }: { route: string; pictures: Pictures; className?: string; saved?: Saved }) {
  const image = pictures.get(route);
  return <span className={[styles.picture, className].join(" ")} aria-hidden>
    {/* eslint-disable-next-line @next/next/no-img-element -- A capture from the project's own storage, already the right size. */}
    {image ? <img src={image} alt="" decoding="async" draggable={false} /> : <i className={styles.blank} />}
    {saved && (saved.design.edited || !image) && <Latest key={saved.design.designId + saved.design.updatedAt} {...saved} />}
  </span>;
}

/** The page stays in view while Studio gets the working one ready. */
export function Opening({ route, pictures, children }: { route: string; pictures: Pictures; children: string }) {
  return <section className={styles.opening}>
    <Picture route={route} pictures={pictures} />
    <h1>{pageTitle(route)}</h1>
    <p role="status"><i aria-hidden />{children}</p>
  </section>;
}
