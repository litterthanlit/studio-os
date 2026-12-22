"use client";

import React from "react";
import { RotateCw } from "lucide-react";
import { missingFromRepo } from "@/lib/repo/repo-found";
import type { TasteProfile } from "@/types/taste-profile";
import type { FidelityMode } from "@/lib/canvas/directive-compiler";
import { InspectorSegmentedControl } from "./inspector/InspectorField";

interface TasteCardProps {
  tasteProfile: TasteProfile | null;
  fidelityMode: FidelityMode;
  onFidelityChange: (mode: FidelityMode) => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  refreshError: boolean;
  hasReferences: boolean;
  hideFidelity?: boolean;
}

const FIDELITY_OPTIONS: Array<{ value: FidelityMode; label: string }> = [
  { value: "close", label: "Safe" },
  { value: "balanced", label: "Balanced" },
  { value: "push", label: "Creative" },
];

export function TasteCard({
  tasteProfile,
  fidelityMode,
  onFidelityChange,
  onRefresh,
  isRefreshing,
  refreshError,
  hasReferences,
  hideFidelity = false,
}: TasteCardProps) {
  // Empty state — no taste profile
  if (!tasteProfile) {
    return (
      <div className="px-3 py-2.5">
        <p className="text-[11px] leading-snug text-[var(--text-muted)]">
          Add references and generate to extract your taste profile
        </p>
      </div>
    );
  }

  const {
    origin,
    repoFound,
    summary,
    archetypeMatch,
    archetypeConfidence,
    adjectives,
    colorBehavior,
    layoutBias,
    typographyTraits,
    imageTreatment,
    ctaTone,
    avoid,
    confidence,
    referenceCount,
    dominantReferenceType,
    warnings,
  } = tasteProfile;

  const isLowConfidence = archetypeConfidence < 0.5;
  // A repo has no archetype, layout or imagery to report. It has colors, fonts and a summary.
  const isRepoSeed = origin === "repo-seed";
  const repoGaps = isRepoSeed && repoFound ? missingFromRepo(repoFound) : null;

  // Color swatches: prefer suggestedColors, fall back to palette name
  const colors: string[] = [];
  if (colorBehavior?.suggestedColors) {
    const sc = colorBehavior.suggestedColors;
    if (sc.background) colors.push(sc.background);
    if (sc.surface) colors.push(sc.surface);
    if (sc.text) colors.push(sc.text);
    if (sc.accent) colors.push(sc.accent);
    if (sc.secondary) colors.push(sc.secondary);
  }
  if (isRepoSeed) colors.push(...(repoFound?.named ?? []).map(({ value }) => value));

  // Avoid list: show max 3, "+N more" tooltip for rest
  const visibleAvoids = avoid.slice(0, 3);
  const extraAvoidCount = Math.max(0, avoid.length - 3);

  return (
    <div className="px-3 pt-2.5 pb-2.5">
      {/* Header: TASTE label + archetype + refresh */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="mono-kicker shrink-0">
            Taste
          </span>

          {/* Archetype badge */}
          {isRepoSeed ? (
            <span className="truncate text-[11px] text-[var(--text-muted)]">From your repo</span>
          ) : isLowConfidence ? (
            <span className="truncate text-[11px] text-[var(--text-muted)]">
              {archetypeMatch} · {Math.round(archetypeConfidence * 100)}% (low confidence)
            </span>
          ) : (
            <span className="truncate rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-primary)]">
              {archetypeMatch}
              <span className="ml-1 font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                {Math.round(archetypeConfidence * 100)}%
              </span>
            </span>
          )}
        </div>

        {/* Refresh button */}
        <button
          type="button"
          onClick={onRefresh}
          disabled={isRefreshing || !hasReferences}
          className={`shrink-0 rounded-[4px] p-1 transition-colors ${
            !hasReferences
              ? "cursor-default text-[var(--text-placeholder)]"
              : isRefreshing
                ? "cursor-wait text-[var(--text-muted)]"
                : refreshError
                  ? "cursor-pointer text-[var(--destructive)]"
                  : "cursor-pointer text-[var(--text-muted)] hover:bg-[var(--inspector-control-bg)] hover:text-[var(--accent-text)]"
          }`}
          title="Refresh taste profile"
          aria-label="Refresh taste profile"
        >
          <RotateCw
            size={12}
            className={isRefreshing ? "animate-spin" : ""}
          />
        </button>
      </div>

      <div role="status">
        {refreshError && !isRefreshing && (
          <p className="mb-2 text-[12px] leading-snug text-[var(--text-secondary)]">
            Couldn&apos;t read your images just now. Your taste is unchanged.
          </p>
        )}
      </div>

      <div className="mb-2 rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2.5 py-2">
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-[12px] text-[var(--text-muted)]">
            Taste brief
          </span>
          {!isRepoSeed && (
            <span className="font-mono text-[9.5px] tabular-nums text-[var(--text-muted)]">
              {referenceCount} refs · {Math.round(confidence * 100)}%
            </span>
          )}
        </div>
        <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
          {summary || `A ${archetypeMatch} direction from ${dominantReferenceType} references.`}
        </p>
        {repoGaps && <p className="mt-1 text-[11px] leading-snug text-[var(--text-muted)]">{repoGaps}</p>}
      </div>

      {/* Adjective pills — limit 5 */}
      {adjectives.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {adjectives.slice(0, 5).map((adj) => (
            <span
              key={adj}
              className="rounded-[4px] border border-[#4B57DB]/25 bg-[var(--accent-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-text)]"
            >
              {adj}
            </span>
          ))}
        </div>
      )}

      {/* Color swatches */}
      {colors.length > 0 && (
        <div className="mb-2 flex items-center gap-1.5">
          {colors.slice(0, 6).map((color, i) => (
            <div
              key={i}
              className="h-3.5 w-3.5 shrink-0 rounded-[2px] border border-[var(--inspector-border)]"
              style={{ backgroundColor: color }}
              title={color}
            />
          ))}
        </div>
      )}

      {/* Layout traits */}
      {!isRepoSeed && (
        <>
          <div className="mb-2 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[var(--text-muted)]">
            {layoutBias.density && (
              <span>
                Density: <span className="text-[var(--text-primary)]">{layoutBias.density}</span>
              </span>
            )}
            {layoutBias.heroStyle && (
              <span>
                Hero: <span className="text-[var(--text-primary)]">{layoutBias.heroStyle}</span>
              </span>
            )}
            {layoutBias.whitespaceIntent && (
              <span>
                Space: <span className="text-[var(--text-primary)]">{layoutBias.whitespaceIntent}</span>
              </span>
            )}
          </div>

          <div className="mb-2 grid grid-cols-2 gap-1.5 text-[10px] leading-snug">
            <TasteBriefTrait label="Type" value={`${typographyTraits.headingTone} · ${typographyTraits.scale}`} />
            <TasteBriefTrait label="Images" value={`${imageTreatment.style} · ${imageTreatment.sizing}`} />
            <TasteBriefTrait label="Color" value={`${colorBehavior.mode} · ${colorBehavior.accentStrategy}`} />
            <TasteBriefTrait label="CTA" value={`${ctaTone.style} · ${ctaTone.hierarchy}`} />
          </div>
        </>
      )}

      {/* Avoid list */}
      {visibleAvoids.length > 0 && (
        <div className="mb-2 text-[11px] text-[var(--text-muted)]">
          <span>Avoids: </span>
          {visibleAvoids.map((item, i) => (
            <React.Fragment key={item}>
              <span className="text-[var(--destructive)]/80">{item}</span>
              {i < visibleAvoids.length - 1 && <span>, </span>}
            </React.Fragment>
          ))}
          {extraAvoidCount > 0 && (
            <span
              className="ml-1 cursor-default"
              title={avoid.slice(3).join(", ")}
            >
              +{extraAvoidCount} more
            </span>
          )}
        </div>
      )}

      {warnings.length > 0 && (
        <div className="mb-2 rounded-[4px] border border-[#F59E0B]/30 bg-[#F59E0B]/10 px-2 py-1.5 text-[10.5px] leading-snug text-[var(--text-secondary)]">
          {warnings[0]}
        </div>
      )}

      {/* Fidelity selector */}
      {!hideFidelity && (
        <div className="pt-1">
          <InspectorSegmentedControl
            ariaLabel="Taste fidelity"
            value={fidelityMode}
            options={FIDELITY_OPTIONS}
            onChange={onFidelityChange}
          />
        </div>
      )}
    </div>
  );
}

function TasteBriefTrait({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[4px] border border-[var(--inspector-border)] bg-[var(--inspector-control-bg)] px-2 py-1">
      <div className="text-[12px] text-[var(--text-muted)]">
        {label}
      </div>
      <div className="truncate text-[10.5px] text-[var(--text-primary)]" title={value}>
        {value}
      </div>
    </div>
  );
}
