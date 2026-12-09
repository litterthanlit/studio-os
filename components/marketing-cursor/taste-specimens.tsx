import type { ReactNode } from "react";
import { designTokens } from "@/lib/design/tokens";

const ed = designTokens.editor;

const TYPE_SCALE = [
  { size: 48, label: "Display", serif: true },
  { size: 32, label: "Title", serif: true },
  { size: 20, label: "Heading", serif: false },
  { size: 15, label: "Body", serif: false },
  { size: 12, label: "Label", serif: false },
] as const;

const SPACING = [4, 8, 16, 24, 32, 48] as const;

const RADII = [
  { name: "Control", value: ed.radius.control.value },
  { name: "Button", value: ed.radius.button.value },
  { name: "Group", value: ed.radius.group.value },
  { name: "Panel", value: ed.radius.panel.value },
  { name: "Pill", value: ed.radius.pill.value },
] as const;

const COLORS = [
  { name: "Canvas", value: ed.canvas.value },
  { name: "Panel", value: ed.panel.value },
  { name: "Group", value: ed.group.value },
  { name: "Muted", value: ed.textMuted.value },
  { name: "Ink", value: ed.ink.value },
  { name: "Accent", value: "#4B57DB" },
] as const;

/**
 * The editor's own tokens, set as a specimen sheet. Values come from `designTokens.editor`,
 * so the site shows exactly what the product compiles to.
 */
export function TasteSpecimens() {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Specimen caption="Type scale" detail="Noto Serif · Geist" className="md:row-span-2">
        <ul className="space-y-3.5">
          {TYPE_SCALE.map((t) => (
            <li key={t.size} className="flex items-baseline justify-between gap-4 border-b border-[#ECECEA] pb-3 last:border-0 last:pb-0">
              <span
                className="truncate leading-none tracking-[-0.02em] text-[#18181B]"
                style={{
                  fontSize: `clamp(${Math.max(12, Math.round(t.size * 0.6))}px, ${t.size / 12}vw, ${t.size}px)`,
                  fontFamily: t.serif ? '"Noto Serif", Georgia, serif' : undefined,
                  fontWeight: t.serif ? 400 : 500,
                }}
              >
                {t.label}
              </span>
              <span className="shrink-0 font-mono text-[11px] text-[#6C6C76]">{t.size}</span>
            </li>
          ))}
        </ul>
      </Specimen>

      <Specimen caption="Spacing" detail="4-pt rhythm">
        <ul className="space-y-2">
          {SPACING.map((s) => (
            <li key={s} className="flex items-center gap-3">
              <span className="w-6 text-right font-mono text-[11px] text-[#6C6C76]">{s}</span>
              <span className="h-2 rounded-[2px] bg-[#4B57DB]" style={{ width: s * 2.5, opacity: 0.35 + s / 80 }} />
            </li>
          ))}
        </ul>
      </Specimen>

      <Specimen caption="Radius" detail="Inner = outer − inset">
        <ul className="grid grid-cols-5 gap-2">
          {RADII.map((r) => (
            <li key={r.name} className="flex flex-col items-center gap-2">
              <span
                className="aspect-square w-full max-w-[44px] border border-[#18181B]/70 bg-white"
                style={{ borderRadius: r.value }}
              />
              <span className="font-mono text-[10px] text-[#6C6C76]">{r.value === "999px" ? "Full" : r.value.replace("px", "")}</span>
            </li>
          ))}
        </ul>
      </Specimen>

      <Specimen caption="Color" detail="Neutral, one accent" className="md:col-span-2">
        <ul className="grid grid-cols-3 gap-2 sm:grid-cols-6">
          {COLORS.map((c) => (
            <li key={c.name}>
              <span
                className="block h-12 rounded-[6px] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)]"
                style={{ background: c.value }}
              />
              <p className="mt-1.5 text-[12px] font-medium text-[#18181B]">{c.name}</p>
              <p className="font-mono text-[10px] uppercase text-[#6C6C76]">{c.value.replace("#", "")}</p>
            </li>
          ))}
        </ul>
      </Specimen>
    </div>
  );
}

function Specimen({
  caption,
  detail,
  className,
  children,
}: {
  caption: string;
  detail: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <figure className={`flex flex-col rounded-[16px] bg-white p-1.5 shadow-[0_1px_2px_rgba(0,0,0,0.04),0_8px_32px_rgba(0,0,0,0.06)] ${className ?? ""}`}>
      <div className="flex flex-1 flex-col justify-center rounded-[10px] bg-[#F5F5F4] p-4 sm:p-5">{children}</div>
      <figcaption className="flex items-baseline justify-between gap-3 px-2.5 pb-1 pt-2.5">
        <span className="text-[13px] font-medium text-[#18181B]">{caption}</span>
        <span className="text-[12px] text-[#6C6C76]">{detail}</span>
      </figcaption>
    </figure>
  );
}
