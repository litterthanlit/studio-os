import { pageTitle } from "@/lib/editor/cloud/pages";
import styles from "./workshop.module.css";

/** Pictures of the app's pages, by path. */
export type Pictures = ReadonlyMap<string, string>;

/** The captured page. Without one, its name holds the place. */
export function Picture({ route, pictures, className }: { route: string; pictures: Pictures; className?: string }) {
  const image = pictures.get(route);
  return <span className={[styles.picture, className].join(" ")} aria-hidden>
    {/* eslint-disable-next-line @next/next/no-img-element -- A capture from the project's own storage, already the right size. */}
    {image ? <img src={image} alt="" decoding="async" draggable={false} /> : <span>{route}</span>}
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
