"use client";

import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import Link from "next/link";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** The large place at the top of Home: a picture, and beside it what it leads to. */
export const spread = "grid items-end gap-x-10 gap-y-5 lg:grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)]";
export const pictured = "relative col-start-1 row-start-1 aspect-[16/10] overflow-hidden rounded-card bg-shell-surface shadow-[0_0_0_1px_var(--shell-hairline),var(--shell-shadow-panel)] outline-offset-3 outline-accent-text transition-transform duration-200 ease-out motion-safe:group-has-[[data-open]:hover]/card:-translate-y-0.5";
/** Its one button. A press anywhere around it does the same. */
export const action = "shell-button-primary mt-5 flex h-12 w-full items-center justify-center px-8 text-[15px] after:absolute after:inset-0 lg:inline-flex lg:w-auto lg:min-w-40";
/** A way to somewhere else, beside the one that the whole card is. */
export const aside = "shell-focus relative z-10 inline-flex min-h-11 min-w-11 items-center justify-center rounded-panel px-2 text-[13px] text-shell-secondary transition-colors duration-(--duration-fast) hover:text-shell-text";

// A return from Studio can arrive before the signed-in project cards have loaded.
function focusReturningProject(link: HTMLAnchorElement | null) {
  if (link && location.hash === "#" + link.id) {
    link.focus({ preventScroll: true });
    link.closest("li")?.scrollIntoView({ block: "nearest" });
  }
}

/** A project by its picture. All of the card leads to one place, and what stands in `links` leads elsewhere.
 *  The `first` one is large and says so on a button. */
export function ProjectCard({ name, repo, about, image, face, href, page, anchor, first, links, onOpen, onDelete }: {
  name: string;
  repo?: string;
  about: string;
  /** What `href` leads to, as it was last seen. */
  image?: string;
  /** Stands there without a picture. */
  face: ReactNode;
  href: string;
  /** The page that opens, when the name alone doesn't say it. */
  page?: string;
  anchor?: string;
  first?: boolean;
  links?: ReactNode;
  onOpen?: (event: MouseEvent, picture: HTMLElement) => void;
  onDelete: () => void;
}) {
  const [missing, miss] = useState<string>();
  /** They are about to press it. Everything it needs can come already. */
  const [near, approach] = useState(false);
  const picture = useRef<HTMLDivElement>(null);
  const open = (words: string, look: string) => <Link ref={anchor ? focusReturningProject : undefined} id={anchor} href={href} prefetch={near || null}
    data-open aria-label={["Open " + name, page].filter(Boolean).join(", ")} className={look}
    onPointerEnter={() => approach(true)} onFocus={() => approach(true)} onClick={event => onOpen?.(event, picture.current!)}>{words}</Link>;
  return (
    <li className={cn("group/card relative min-w-0", first ? [spread, "col-span-full pb-4"] : "grid content-start")}>
      <div ref={picture} className={cn(pictured, !first && "group-has-[[data-open]:focus-visible]/card:outline-2")}>
        {face}
        {image && image !== missing && (
          // eslint-disable-next-line @next/next/no-img-element -- A capture from the project's own storage, already the right size.
          <img src={image} alt="" loading={first ? "eager" : "lazy"} fetchPriority={first ? "high" : undefined} draggable={false}
            onError={() => miss(image)} className="absolute inset-0 h-full w-full bg-shell-surface object-cover object-top" />
        )}
        {!first && <span aria-hidden className="absolute bottom-3 left-3 rounded-full bg-shell-text px-3.5 py-1.5 text-[13px] font-medium text-shell-page opacity-0 transition-opacity duration-(--duration-fast) group-has-[[data-open]:hover]/card:opacity-100 group-has-[[data-open]:focus-visible]/card:opacity-100">Open</span>}
      </div>
      <div className={first ? "min-w-0" : "-mr-2 mt-3 flex min-w-0 flex-wrap items-start [&>a]:-mt-3"}>
        <div className="min-w-0 flex-1 basis-0">
          <h2 className={cn("font-medium text-shell-text", first ? "break-words text-[20px] leading-7" : "truncate text-[14px] leading-5")}>
            {first ? name : open(name, "outline-none after:absolute after:inset-0")}
          </h2>
          {repo && <p className="truncate text-[13px] leading-5 text-shell-secondary">{repo}</p>}
          <p className={cn("text-[13px] leading-5 text-shell-secondary", first && "mt-3 text-[14px]")}>{about}</p>
        </div>
        {first && open("Open", action)}
        {first ? <div className="-ml-2 mt-2 flex flex-wrap">{links}</div> : links}
      </div>
      <button
        type="button"
        onClick={onDelete}
        aria-label={`Delete ${name}`}
        className="surface-float z-10 col-start-1 row-start-1 m-2 flex self-start justify-self-end h-11 w-11 items-center justify-center text-shell-secondary opacity-0 transition-[opacity,color,background-color] duration-(--duration-fast) hover:bg-error/10 hover:text-error shell-focus focus-visible:opacity-100 group-hover/card:opacity-100 group-focus-within/card:opacity-100 sm:h-8 sm:w-8 [@media(hover:none)]:opacity-100"
      >
        <Trash2 size={14} strokeWidth={1.5} />
      </button>
    </li>
  );
}
