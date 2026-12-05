import type { RepoAnalysisResult, RepoFramework } from "@/lib/repo/repo-types";

const LABEL = "mono-kicker text-[#6B6B6B]";

const FRAMEWORK_LABELS: Record<RepoFramework, string> = {
  "nextjs-app": "Next.js App",
  "nextjs-pages": "Next.js Pages",
  "vite-react": "Vite + React",
  astro: "Astro",
  react: "React",
  unknown: "Web App",
};

const SWATCH_KEYS = ["background", "surface", "card", "primary", "accent", "secondary", "foreground", "text", "border", "muted"];

function previewSwatches(vars: Record<string, string>, fallback?: RepoAnalysisResult["designTokens"]["colors"]): string[] {
  const entries = Object.entries(vars);
  const ordered = [
    ...SWATCH_KEYS.flatMap((hint) => entries.filter(([k]) => k.toLowerCase().includes(hint)).slice(0, 1)),
    ...entries,
  ].map(([, v]) => v);
  if (ordered.length === 0 && fallback) {
    ordered.push(fallback.background, fallback.surface, fallback.primary, fallback.accent, fallback.text, fallback.border);
  }
  const seen = new Set<string>();
  return ordered.filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase())).slice(0, 6);
}

/** What the analyzer found in a repo: stack, swatches and fonts. Shown while the project is created. */
export function AnalysisPreview({ analysis }: { analysis: RepoAnalysisResult }) {
  const lightSwatches = previewSwatches(analysis.extractedCssVars.light, analysis.designTokens.colors);
  const darkSwatches = previewSwatches(analysis.extractedCssVars.dark);
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        {[
          FRAMEWORK_LABELS[analysis.framework] ?? "Web App",
          ...(analysis.tailwindVersion !== "none" ? [`Tailwind ${analysis.tailwindVersion}`] : []),
          ...analysis.uiLibraries.slice(0, 4),
          `${analysis.stats.routeCount} ${analysis.stats.routeCount === 1 ? "route" : "routes"}`,
          `${analysis.stats.componentCount} ${analysis.stats.componentCount === 1 ? "component" : "components"}`,
        ].map((badge) => (
          <span key={badge} className="rounded-[2px] border border-[#E5E5E0] px-2 py-0.5 font-mono text-[11px] text-[#1A1A1A]">
            {badge}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-2">
          <span className={LABEL}>Swatches</span>
          {[
            { label: "Light", swatches: lightSwatches },
            { label: "Dark", swatches: darkSwatches },
          ].map(({ label, swatches }) =>
            swatches.length > 0 ? (
              <div key={label} className="flex items-center gap-1.5">
                <span className="w-9 font-mono text-[11px] text-[#6B6B6B]">{label}</span>
                {swatches.map((value) => (
                  <span key={value} title={value} className="h-5 w-5 rounded-[2px] border border-[#E5E5E0]" style={{ backgroundColor: value }} />
                ))}
              </div>
            ) : null,
          )}
        </div>
        <div className="flex flex-col gap-2">
          <span className={LABEL}>Fonts</span>
          <span className="text-[13px]">
            {analysis.fonts.length > 0
              ? analysis.fonts.slice(0, 4).map((f) => f.family).join(", ")
              : analysis.designTokens.typography.fontFamily}
          </span>
        </div>
      </div>
    </>
  );
}
