"use client";

import * as React from "react";
import { Check, Copy, Search } from "lucide-react";
import { countComponentSources, filesReadText, type RepoComponentSummary } from "@/lib/repo/repo-types";

function componentCountText(components: RepoComponentSummary[]): string {
  const { read, inferred, unknown } = countComponentSources(components);
  if (unknown > 0) return `${components.length} found. Re-sync to see which were read from source.`;
  return inferred > 0 ? `${read} read from source, ${inferred} guessed from file names` : `${read} read from source`;
}

export function RepoComponents({ components, summary }: { components: RepoComponentSummary[]; summary?: unknown }) {
  const [query, setQuery] = React.useState("");
  const [copied, setCopied] = React.useState<string | null>(null);
  const search = query.trim().toLowerCase();
  const matches = components.filter(({ name, filePath, props }) =>
    [name, filePath, ...(props ?? [])].some((value) => value.toLowerCase().includes(search)),
  );
  const filesRead = filesReadText(summary);

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2 p-2 text-[12px] text-[var(--text-secondary)]">
      <label className="flex items-center gap-1.5 rounded-[6px] border border-[var(--border-subtle)] px-2 focus-within:border-[var(--accent)]">
        <Search size={13} />
        <input
          type="search"
          placeholder="Search components"
          aria-label="Search components"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-8 min-w-0 flex-1 bg-transparent outline-none"
        />
      </label>
      <p className="px-1 text-[11px]" aria-live="polite">
        {search ? `${matches.length} of ${components.length} match. ` : ""}{componentCountText(components)}
        {filesRead && <span className="block text-[var(--text-muted)]">{filesRead}</span>}
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto" key={search}>
        {matches.map(({ name, filePath, props, importPath, source }) => {
          const key = `${filePath}#${name}`;
          return (
            <details key={key} className="group border-b border-[var(--border-subtle)] px-1 py-2">
              <summary className="cursor-pointer truncate font-medium text-[var(--text-primary)]" title={name}>
                {name}
                {source === "inferred" && <span className="font-normal text-[var(--text-muted)]"> · guessed</span>}
                <span className="mt-0.5 block truncate text-[11px] font-normal text-[var(--text-muted)] group-open:hidden" dir="rtl" title={filePath}>
                  <bdi>{filePath}</bdi>
                </span>
              </summary>
              <p className="mt-2 break-all">{filePath}</p>
              {source === "inferred" && <p className="mt-1">The name is a guess from the file name. Studio did not read this file.</p>}
              {!!props?.length && <p className="mt-1 break-words">Props · {props.join(", ")}</p>}
              <button
                type="button"
                title={importPath}
                className="mt-2 flex cursor-pointer items-center gap-1.5 text-[var(--accent-text)]"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(importPath);
                    setCopied(key);
                  } catch {
                    window.prompt("Copy import path", importPath);
                  }
                }}
              >
                {copied === key ? <Check size={12} /> : <Copy size={12} />}
                {copied === key ? "Copied" : "Copy import path"}
              </button>
            </details>
          );
        })}
        {!matches.length && <p className="p-2">No matching components</p>}
      </div>
    </section>
  );
}
