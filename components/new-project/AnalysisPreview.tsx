import type { RepoAnalysisResult, RepoFramework } from "@/lib/repo/repo-types";
import { foundSwatches } from "@/lib/repo/setup-steps";

const KICKER = "text-[13px] font-medium text-shell-text";
const CARD = "flex flex-col rounded-panel bg-shell-input p-3.5";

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
        <span key={value} title={value} className="h-7 flex-1 rounded-[4px] border border-shell-hairline" style={{ backgroundColor: value }} />
      ))}
    </div>
  );
}

/** What the analyzer found: stack chips, light and dark swatches, fonts. */
export function AnalysisPreview({ analysis }: { analysis: RepoAnalysisResult }) {
  const swatches = foundSwatches(analysis);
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
          <li key={chip} className="rounded-[6px] bg-shell-input px-2 py-1 text-[12px] font-medium text-shell-text">
            {chip}
          </li>
        ))}
      </ul>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className={`${CARD} gap-2.5`}>
          <span className={KICKER}>{swatches.dark.length > 0 ? "Colors, light and dark" : "Colors"}</span>
          <SwatchRow label="Light" colors={swatches.light} />
          <SwatchRow label="Dark" colors={swatches.dark} />
          {swatches.light.length + swatches.dark.length === 0 ? <span className="text-[14px]">No colors found in this repo.</span> : null}
        </div>
        <div className={`${CARD} gap-2`}>
          <span className={KICKER}>Typography</span>
          {fonts.length > 0 ? (
            fonts.map((font, i) => (
              <span key={font.family} className={i === 0 ? "text-[16px] font-medium" : "text-[14px]"}>
                {font.family}
                {font.weights.length > 0 ? (
                  <span className="text-[13px] font-normal text-shell-secondary"> · {font.weights.slice(0, 4).join(" ")}</span>
                ) : null}
              </span>
            ))
          ) : (
            <span className="text-[14px]">No fonts found in this repo.</span>
          )}
        </div>
      </div>
    </>
  );
}
