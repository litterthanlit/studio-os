"use client";

/**
 * Curated 70/30 UI reference wall:
 * ~70% structural references (typography, layout grids, UI controls, spacing rhythm)
 * ~30% tonal & material references (industrial hardware, architectural light).
 */
export function TasteMoodboardGallery() {
  return (
    <div
      className="grid grid-cols-2 gap-3 sm:grid-cols-3"
      aria-label="Curated design reference wall mixing typography, UI controls, layout grids, and material photography"
    >
      {/* Column 1 */}
      <div className="flex flex-col gap-3">
        {/* Typography specimen */}
        <div className="rounded-[10px] border border-[#E5E5E0] bg-white p-4 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <p
            className="text-[38px] font-normal leading-none tracking-[-0.03em] text-[#18181B]"
            style={{ fontFamily: '"Noto Serif", Georgia, serif' }}
          >
            Aa
          </p>
          <div className="mt-4 flex items-center justify-between border-t border-[#F0F0EE] pt-2.5 font-mono text-[10px] text-[#6B6B75]">
            <span>48 / 24 / 14</span>
            <span>-0.03em</span>
          </div>
        </div>

        {/* Architectural light (tonal reference) */}
        <div className="overflow-hidden rounded-[10px] border border-[#E5E5E0] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          {/* eslint-disable-next-line @next/next/no-img-element -- local static asset */}
          <img
            src="/marketing/ref-architecture-light.jpg"
            alt="Minimalist travertine gallery with geometric afternoon light"
            className="block aspect-[3/4] w-full object-cover"
          />
        </div>
      </div>

      {/* Column 2 */}
      <div className="flex flex-col gap-3">
        {/* Industrial design hardware (material reference) */}
        <div className="overflow-hidden rounded-[10px] border border-[#E5E5E0] bg-white shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          {/* eslint-disable-next-line @next/next/no-img-element -- local static asset */}
          <img
            src="/marketing/ref-industrial-dial.jpg"
            alt="Matte anodized aluminum rotary dial and tactile matte black buttons"
            className="block aspect-[4/3] w-full object-cover"
          />
        </div>

        {/* UI controls & layout semantics */}
        <div className="rounded-[10px] border border-[#E5E5E0] bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="grid grid-cols-3 gap-1 rounded-[6px] bg-[#F5F5F4] p-1 text-center text-[10px] font-medium">
            <span className="rounded-[4px] bg-white py-1 text-[#18181B] shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
              Fill
            </span>
            <span className="py-1 text-[#6B6B75]">Hug</span>
            <span className="py-1 text-[#6B6B75]">Fixed</span>
          </div>
          <div className="mt-3 space-y-1.5 text-[11px]">
            <div className="flex items-center justify-between rounded-[4px] bg-[#F7F7F5] px-2 py-1">
              <span className="text-[#6B6B75]">Gap</span>
              <span className="font-mono text-[#18181B]">16px</span>
            </div>
            <div className="flex items-center justify-between rounded-[4px] bg-[#F7F7F5] px-2 py-1">
              <span className="text-[#6B6B75]">Radius</span>
              <span className="font-mono text-[#18181B]">8px</span>
            </div>
          </div>
        </div>

        {/* Spacing rhythm study */}
        <div className="rounded-[10px] border border-[#E5E5E0] bg-white p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <div className="h-2 w-4 rounded-[2px] bg-[#4B57DB]" />
              <span className="font-mono text-[10px] text-[#6B6B75]">8</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="h-2 w-8 rounded-[2px] bg-[#4B57DB]/70" />
              <span className="font-mono text-[10px] text-[#6B6B75]">16</span>
            </div>
            <div className="flex items-center gap-2">
              <div className="h-2 w-16 rounded-[2px] bg-[#18181B]" />
              <span className="font-mono text-[10px] text-[#6B6B75]">32</span>
            </div>
          </div>
        </div>
      </div>

      {/* Column 3 */}
      <div className="col-span-2 grid grid-cols-2 gap-3 sm:col-span-1 sm:flex sm:flex-col">
        {/* Editorial layout grid */}
        <div className="rounded-[10px] border border-[#E5E5E0] bg-[#FAFAF8] p-3.5 shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="flex items-center justify-between border-b border-[#E5E5E0] pb-2">
            <span className="font-mono text-[9px] text-[#6B6B75]">01</span>
            <span className="font-mono text-[9px] text-[#6B6B75]">Grid 12</span>
          </div>
          <p
            className="mt-3 text-[15px] leading-[1.2] tracking-[-0.02em] text-[#18181B]"
            style={{ fontFamily: '"Noto Serif", Georgia, serif' }}
          >
            Proportion before ornament.
          </p>
          <div className="mt-3 grid grid-cols-2 gap-1.5">
            <div className="h-7 rounded-[3px] bg-[#ECECE8]" />
            <div className="h-7 rounded-[3px] bg-[#ECECE8]" />
          </div>
        </div>

        {/* Dark instrument UI */}
        <div className="rounded-[10px] border border-[#2A2A2E] bg-[#111113] p-3.5 text-[#F4F4F5] shadow-[0_1px_2px_rgba(0,0,0,0.06)]">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-[#F4F4F5]">Contrast</span>
            <span className="font-mono text-[10px] text-[#A1A1AA]">12.4:1</span>
          </div>
          <div className="mt-3 space-y-1.5">
            <div className="h-1.5 w-full rounded-full bg-[#232327]">
              <div className="h-1.5 w-[72%] rounded-full bg-[#4B57DB]" />
            </div>
            <div className="flex justify-between font-mono text-[9px] text-[#A1A1AA]">
              <span>1440px</span>
              <span>120ms</span>
            </div>
          </div>
        </div>

        {/* Dark hardware material reference */}
        <div className="col-span-2 overflow-hidden rounded-[10px] border border-[#E5E5E0] bg-[#111113] shadow-[0_1px_2px_rgba(0,0,0,0.03)] sm:col-span-1">
          {/* eslint-disable-next-line @next/next/no-img-element -- local static asset */}
          <img
            src="/marketing/ref-dark-hardware.jpg"
            alt="Matte black anodized aluminum audio dial with precision hairline groove"
            className="block aspect-[4/3] w-full object-cover"
          />
        </div>
      </div>
    </div>
  );
}
