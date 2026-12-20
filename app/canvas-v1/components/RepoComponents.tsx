"use client";

import * as React from "react";
import { Check, Copy, Search, Sparkles } from "lucide-react";
import type { RepoComponentSummary } from "@/lib/repo/repo-types";

export function RepoComponents({
  components,
  onUseComponent,
  onEditLiveComponent,
}: {
  components: RepoComponentSummary[];
  onUseComponent?: (component: RepoComponentSummary) => void;
  onEditLiveComponent?: (component: RepoComponentSummary) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [copied, setCopied] = React.useState<string | null>(null);
  const search = query.trim().toLowerCase();
  const matches = components.filter(({ name, filePath, props }) =>
    [name, filePath, ...(props ?? [])].some((value) => value.toLowerCase().includes(search)),
  );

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
        {search ? `${matches.length} of ` : ""}{components.length} indexed from source
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto" key={search}>
        {matches.map((component) => {
          const { name, filePath, props, importPath } = component;
          const key = `${filePath}#${name}`;
          return (
            <details key={key} className="group border-b border-[var(--border-subtle)] px-1 py-2">
              <summary className="cursor-pointer truncate font-medium text-[var(--text-primary)]" title={name}>
                {name}
                <span className="mt-0.5 block truncate text-[11px] font-normal text-[var(--text-muted)] group-open:hidden" dir="rtl" title={filePath}>
                  <bdi>{filePath}</bdi>
                </span>
              </summary>
              <p className="mt-2 break-all">{filePath}</p>
              {!!props?.length && <p className="mt-1 break-words">Props · {props.join(", ")}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-3">
                {onEditLiveComponent ? (
                  <button
                    type="button"
                    className="cursor-pointer rounded-[4px] bg-[var(--ed-group)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] hover:opacity-90"
                    onClick={() => onEditLiveComponent(component)}
                  >
                    Edit live
                  </button>
                ) : null}
                <button
                  type="button"
                  title={importPath}
                  className="flex cursor-pointer items-center gap-1.5 text-[var(--accent-text)]"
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
                {onUseComponent && (
                  <button
                    type="button"
                    className="flex cursor-pointer items-center gap-1 text-[var(--text-primary)] hover:text-[var(--accent-text)]"
                    onClick={() => onUseComponent(component)}
                  >
                    <Sparkles size={11} />
                    <span>Use in prompt</span>
                  </button>
                )}
              </div>
            </details>
          );
        })}
        {!matches.length && <p className="p-2">No matching components</p>}
      </div>
    </section>
  );
}
