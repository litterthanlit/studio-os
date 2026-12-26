import { useEffect, useState } from "react";
import type { CloudResponse, CloudSession } from "@/lib/cloud/types";
import { displayValue } from "./Preview";
import { readReview } from "./useCloudSession";

export function DraftChanges({ session, token, adaptive }: { session: CloudSession; token?: string; adaptive?: boolean }) {
  const [context, setContext] = useState<CloudResponse["reviewContext"] | null>();
  useEffect(() => {
    const controller = new AbortController();
    readReview(session, token, controller.signal).then(result => {
      if (!controller.signal.aborted) setContext(result ?? null);
    }, () => { if (!controller.signal.aborted) setContext(null); });
    return () => controller.abort();
  }, [session, token]);
  const { edits, optionId } = session.draft!;
  const option = session.options.find(o => o.id === optionId);
  const changes = edits.map((edit, i) => ({ ...edit, info: context?.[i] })).filter(e => e.find !== e.replace);
  return <>
    <h3>{option?.title}</h3>
    {context === undefined && <p role="status">Finding the changed lines…</p>}
    {context === null && <p>Line context unavailable. Showing the exact replacements.</p>}
    {Array.from(new Set(changes.map(e => e.path))).map(path => (
      <section className="ce-stack" key={path}>
        <strong>{path}</strong>
        {changes.filter(e => e.path === path).map(({ find, replace, info }, i) => {
          const left = info?.left ?? "", right = info?.right ?? "";
          const start = left.lastIndexOf("\n") + 1;
          const end = right.includes("\n") ? right.indexOf("\n") : right.length;
          const line = (text: string, sign: string) =>
            sign + " " + (left.slice(start) + text + right.slice(0, end)).split("\n").join("\n" + sign + " ");
          return <div key={i}>
            {info && <p>Line {info.line}{option?.controls.filter(c => info.ids.includes(c.id))
              .map(c => <span key={c.id}> · {c.label} {adaptive && "0 → "}{displayValue(c, c.value)}</span>)}</p>}
            <pre>{left.slice(0, start)}<del>{line(find, "−")}</del>{"\n"}<ins>{line(replace, "+")}</ins>{right.slice(end)}</pre>
          </div>;
        })}
      </section>
    ))}
  </>;
}
