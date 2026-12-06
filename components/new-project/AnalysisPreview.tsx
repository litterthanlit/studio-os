import type { RepoAnalysisResult, RepoFramework } from "@/lib/repo/repo-types";
import { isSafeVariableColor } from "@/lib/canvas/design-variables";
import { storeSwatches } from "@/lib/repo/setup-steps";

const KICKER = "mono-kicker text-text-muted";
const CARD = "flex flex-col rounded-[6px] border-[0.5px] border-border-subtle bg-surface p-3.5";

const FRAMEWORK_LABELS: Record<RepoFramework, string> = {
  "nextjs-app": "Next.js App",
  "nextjs-pages": "Next.js Pages",
  "vite-react": "Vite + React",
  astro: "Astro",
  react: "React",
  unknown: "Web App",
};

function SwatchRow({ label, colors }: { label: string; colors: string[] }) {
  if (colors.length === 0) return null;
  return (
    <div className="flex gap-1" role="img" aria-label={`${label} colors: ${colors.join(", ")}`}>
      {colors.map((value) => (
        <span key={value} title={value} className="h-7 flex-1 rounded-[2px] border border-border" style={{ backgroundColor: value }} />
      ))}
    </div>
  );
}

/** What the analyzer found: stack chips, light and dark swatches from the variable store, fonts. */
export function AnalysisPreview({ analysis }: { analysis: RepoAnalysisResult }) {
  const swatches = storeSwatches(analysis.variableStore);
  const { colors } = analysis.designTokens;
  // Token fallback: often background and surface are the same color; keys must be unique.
  const fallback = [colors.background, colors.surface, colors.text, colors.primary, colors.accent].filter(
    (value, i, all): value is string =>
      typeof value === "string" && isSafeVariableColor(value) && all.findIndex((v) => v?.toLowerCase() === value.toLowerCase()) === i,
  );
  const light = swatches.light.length > 0 ? swatches.light : fallback;
  const chips = [
    FRAMEWORK_LABELS[analysis.framework] ?? "Web App",
    ...(analysis.tailwindVersion !== "none" ? [`Tailwind ${analysis.tailwindVersion}`] : []),
    ...analysis.uiLibraries.slice(0, 4),
    `${analysis.stats.componentCount} ${analysis.stats.componentCount === 1 ? "component" : "components"}`,
  ];
  const fonts = analysis.fonts.slice(0, 3);
  return (
    <>
      <ul className="flex flex-wrap gap-1.5" aria-label="Stack">
        {chips.map((chip) => (
          <li key={chip} className="rounded-[4px] border border-border bg-surface px-2 py-1 text-[12px] font-medium">
            {chip}
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className={`${CARD} gap-2.5`}>
          <span className={KICKER}>{swatches.dark.length > 0 ? "Colors · light / dark" : "Colors"}</span>
          <SwatchRow label="Light" colors={light} />
          <SwatchRow label="Dark" colors={swatches.dark} />
        </div>
        <div className={`${CARD} gap-2`}>
          <span className={KICKER}>Type</span>
          {fonts.length > 0 ? (
            fonts.map((font, i) => (
              <span key={font.family} className={i === 0 ? "text-[16px] font-medium" : "text-[14px]"}>
                {font.family}
                {font.weights.length > 0 ? (
                  <span className="font-mono text-[12px] font-normal text-text-muted"> · {font.weights.slice(0, 4).join(" ")}</span>
                ) : null}
              </span>
            ))
          ) : (
            <span className="text-[14px]">{analysis.designTokens.typography.fontFamily}</span>
          )}
        </div>
      </div>
    </>
  );
}
