// lib/canvas/eyedropper.ts
// Canvas Eyedropper engine — native EyeDropper API with DOM/image pixel fallback.

type NativeEyeDropperResult = { sRGBHex: string };
type NativeEyeDropper = {
  open: (options?: { signal?: AbortSignal }) => Promise<NativeEyeDropperResult>;
};
type NativeEyeDropperCtor = new () => NativeEyeDropper;

let activeCancelFn: (() => void) | null = null;

/** True when the browser exposes the native EyeDropper API. */
export function isNativeEyeDropperSupported(): boolean {
  return typeof window !== "undefined" && "EyeDropper" in window;
}

function channelToHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();
}

function parseAlphaToken(token: string | undefined): number {
  if (!token) return 1;
  const trimmed = token.trim();
  if (trimmed.endsWith("%")) {
    const pct = parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? pct / 100 : 1;
  }
  const num = parseFloat(trimmed);
  return Number.isFinite(num) ? num : 1;
}

/**
 * Pure helper converting CSS color strings (`rgb(...)`, `rgba(...)`, `#rgb`, `#rrggbb`,
 * `#rgba`, `#rrggbbaa`) into uppercase `#RRGGBB`. Returns `null` for `transparent`,
 * `none`, `rgba(..., 0)`, or unparseable values.
 */
export function parseCssColorToHex(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const lower = trimmed.toLowerCase();
  if (lower === "transparent" || lower === "none" || lower === "inherit" || lower === "initial") {
    return null;
  }

  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      const expanded = hex
        .split("")
        .map((ch) => `${ch}${ch}`)
        .join("");
      return `#${expanded.toUpperCase()}`;
    }
    if (/^[0-9a-fA-F]{4}$/.test(hex)) {
      if (hex[3] === "0") return null;
      const expanded = hex
        .slice(0, 3)
        .split("")
        .map((ch) => `${ch}${ch}`)
        .join("");
      return `#${expanded.toUpperCase()}`;
    }
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return `#${hex.toUpperCase()}`;
    }
    if (/^[0-9a-fA-F]{8}$/.test(hex)) {
      if (hex.slice(6, 8) === "00") return null;
      return `#${hex.slice(0, 6).toUpperCase()}`;
    }
    return null;
  }

  // Comma-separated rgb(r, g, b) / rgba(r, g, b, a)
  const commaMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*([^)]+))?\s*\)$/i.exec(
      trimmed
    );
  if (commaMatch) {
    const alpha = parseAlphaToken(commaMatch[4]);
    if (alpha <= 0) return null;
    const r = parseFloat(commaMatch[1]!);
    const g = parseFloat(commaMatch[2]!);
    const b = parseFloat(commaMatch[3]!);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`;
  }

  // CSS Color 4 space-separated rgb(r g b / a)
  const spaceMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)(?:\s*\/\s*([^)]+))?\s*\)$/i.exec(
      trimmed
    );
  if (spaceMatch) {
    const alpha = parseAlphaToken(spaceMatch[4]);
    if (alpha <= 0) return null;
    const r = parseFloat(spaceMatch[1]!);
    const g = parseFloat(spaceMatch[2]!);
    const b = parseFloat(spaceMatch[3]!);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`;
  }

  return null;
}

function sampleImagePixel(img: HTMLImageElement, clientX: number, clientY: number): string | null {
  if (!img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) return null;
  const rect = img.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  const relX = clientX - rect.left;
  const relY = clientY - rect.top;
  if (relX < 0 || relY < 0 || relX > rect.width || relY > rect.height) return null;

  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  const computed = typeof window !== "undefined" ? window.getComputedStyle(img) : null;
  const objectFit = computed?.objectFit || "fill";

  let sx: number;
  let sy: number;

  if (objectFit === "cover") {
    const scale = Math.max(rect.width / natW, rect.height / natH);
    const dispW = natW * scale;
    const dispH = natH * scale;
    const offsetX = (rect.width - dispW) / 2;
    const offsetY = (rect.height - dispH) / 2;
    sx = (relX - offsetX) / scale;
    sy = (relY - offsetY) / scale;
  } else if (objectFit === "contain" || objectFit === "scale-down") {
    const rawScale = Math.min(rect.width / natW, rect.height / natH);
    const scale = objectFit === "scale-down" ? Math.min(1, rawScale) : rawScale;
    const dispW = natW * scale;
    const dispH = natH * scale;
    const offsetX = (rect.width - dispW) / 2;
    const offsetY = (rect.height - dispH) / 2;
    sx = (relX - offsetX) / scale;
    sy = (relY - offsetY) / scale;
    if (sx < 0 || sx >= natW || sy < 0 || sy >= natH) return null;
  } else if (objectFit === "none") {
    const offsetX = (rect.width - natW) / 2;
    const offsetY = (rect.height - natH) / 2;
    sx = relX - offsetX;
    sy = relY - offsetY;
    if (sx < 0 || sx >= natW || sy < 0 || sy >= natH) return null;
  } else {
    sx = (relX / rect.width) * natW;
    sy = (relY / rect.height) * natH;
  }

  const px = Math.max(0, Math.min(natW - 1, Math.floor(sx)));
  const py = Math.max(0, Math.min(natH - 1, Math.floor(sy)));

  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, px, py, 1, 1, 0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    if (data[3] === 0) return null;
    return `#${channelToHex(data[0])}${channelToHex(data[1])}${channelToHex(data[2])}`;
  } catch {
    // CORS-tainted image: fall through cleanly to DOM background stack.
    return null;
  }
}

function hasDirectNonWhitespaceText(el: Element): boolean {
  for (let i = 0; i < el.childNodes.length; i++) {
    const child = el.childNodes[i];
    if (child && child.nodeType === 3 && (child.nodeValue ?? "").trim().length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Samples the topmost visible solid color under `(clientX, clientY)` using DOM hit-testing,
 * with exact pixel sampling for `<img>` elements (including cover/contain mapping) and
 * computed style fallback for backgrounds, SVG fills/strokes, and text colors.
 */
export function sampleColorAtViewportPoint(clientX: number, clientY: number): string | null {
  if (typeof document === "undefined" || typeof document.elementsFromPoint !== "function") {
    return null;
  }
  if (typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return null;
  }

  const stack = document.elementsFromPoint(clientX, clientY);
  for (const el of stack) {
    if (el.hasAttribute("data-eyedropper-overlay") || el.closest("[data-eyedropper-overlay]")) {
      continue;
    }

    if (el.tagName === "IMG") {
      const pixel = sampleImagePixel(el as HTMLImageElement, clientX, clientY);
      if (pixel) return pixel;
    }

    const computed = window.getComputedStyle(el);

    if (el.namespaceURI === "http://www.w3.org/2000/svg") {
      const svgFill = parseCssColorToHex(computed.fill);
      if (svgFill) return svgFill;
      const svgStroke = parseCssColorToHex(computed.stroke);
      if (svgStroke) return svgStroke;
    }

    const bg = parseCssColorToHex(computed.backgroundColor);
    if (bg) return bg;

    if (el.tagName === "HR") {
      const borderTop = parseCssColorToHex(computed.borderTopColor);
      if (borderTop) return borderTop;
    }

    if (hasDirectNonWhitespaceText(el)) {
      const fg = parseCssColorToHex(computed.color);
      if (fg) return fg;
    }
  }

  return null;
}

/**
 * Picks a color from the screen/canvas.
 * Uses the native EyeDropper API when available, and otherwise mounts a full-screen
 * crosshair overlay with a live color swatch + hex readout pill.
 */
export async function pickColorWithEyeDropper(options?: {
  signal?: AbortSignal;
  onAbort?: () => void;
}): Promise<string | null> {
  if (activeCancelFn) {
    const prevCancel = activeCancelFn;
    activeCancelFn = null;
    prevCancel();
  }

  if (options?.signal?.aborted) {
    return null;
  }

  if (isNativeEyeDropperSupported()) {
    const EyeDropperCtor = (window as unknown as { EyeDropper: NativeEyeDropperCtor }).EyeDropper;
    try {
      const result = options?.signal
        ? await new EyeDropperCtor().open({ signal: options.signal })
        : await new EyeDropperCtor().open();
      if (options?.signal?.aborted) return null;
      return parseCssColorToHex(result.sRGBHex);
    } catch {
      options?.onAbort?.();
      return null;
    }
  }

  if (typeof document === "undefined" || !document.body) {
    return null;
  }

  return new Promise<string | null>((resolve) => {
    let settled = false;
    let lastColor: string | null = null;

    const overlay = document.createElement("div");
    overlay.setAttribute("data-eyedropper-overlay", "true");
    overlay.style.position = "fixed";
    overlay.style.inset = "0";
    overlay.style.zIndex = "99999";
    overlay.style.cursor = "crosshair";
    overlay.style.userSelect = "none";
    overlay.style.background = "transparent";

    const pill = document.createElement("div");
    pill.setAttribute("data-eyedropper-overlay", "true");
    pill.style.position = "fixed";
    pill.style.top = "0";
    pill.style.left = "0";
    pill.style.pointerEvents = "none";
    pill.style.display = "flex";
    pill.style.alignItems = "center";
    pill.style.gap = "6px";
    pill.style.padding = "4px 8px";
    pill.style.borderRadius = "4px";
    pill.style.background = "var(--card-bg, #1a1a1a)";
    pill.style.color = "var(--text-primary, #f5f5f5)";
    pill.style.border = "1px solid var(--inspector-control-border, rgba(128,128,128,0.35))";
    pill.style.fontFamily = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
    pill.style.fontSize = "11px";
    pill.style.lineHeight = "1";
    pill.style.boxShadow = "0 4px 12px rgba(0, 0, 0, 0.25)";
    pill.style.opacity = "0";

    const swatch = document.createElement("span");
    swatch.style.width = "12px";
    swatch.style.height = "12px";
    swatch.style.borderRadius = "2px";
    swatch.style.border = "1px solid rgba(128, 128, 128, 0.45)";
    swatch.style.flexShrink = "0";
    swatch.style.backgroundColor = "transparent";

    const label = document.createElement("span");
    label.textContent = "Pick color";

    pill.appendChild(swatch);
    pill.appendChild(label);
    overlay.appendChild(pill);

    const suppressOnce = (ctxEvent: MouseEvent) => {
      ctxEvent.preventDefault();
      ctxEvent.stopPropagation();
    };

    const cleanup = () => {
      if (activeCancelFn === cancelOverlay) {
        activeCancelFn = null;
      }
      options?.signal?.removeEventListener("abort", handleAbort);
      overlay.removeEventListener("mousemove", handleMove);
      overlay.removeEventListener("mousedown", handleMouseDown);
      overlay.removeEventListener("contextmenu", handleContextMenu);
      window.removeEventListener("keydown", handleKeyDown, true);
      overlay.remove();
    };

    const finish = (value: string | null, aborted = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (aborted) options?.onAbort?.();
      resolve(value);
    };

    const cancelOverlay = () => {
      finish(null, true);
    };

    const handleAbort = () => {
      finish(null, true);
    };

    const updatePreview = (clientX: number, clientY: number) => {
      const sampled = sampleColorAtViewportPoint(clientX, clientY);
      lastColor = sampled;
      swatch.style.backgroundColor = sampled ?? "transparent";
      label.textContent = sampled ?? "—";
      const maxX = Math.max(8, (typeof window !== "undefined" ? window.innerWidth : 1200) - 110);
      const maxY = Math.max(8, (typeof window !== "undefined" ? window.innerHeight : 800) - 34);
      const x = Math.min(maxX, clientX + 14);
      const y = Math.min(maxY, clientY + 14);
      pill.style.left = `${x}px`;
      pill.style.top = `${y}px`;
      pill.style.opacity = "1";
    };

    const handleMove = (event: MouseEvent) => {
      updatePreview(event.clientX, event.clientY);
    };

    const handleMouseDown = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.button === 2) {
        if (typeof window !== "undefined") {
          window.addEventListener("contextmenu", suppressOnce, { capture: true, once: true });
          window.setTimeout(() => {
            window.removeEventListener("contextmenu", suppressOnce, { capture: true });
          }, 500);
        }
        finish(null, true);
        return;
      }
      if (event.button !== 0) return;
      const picked = sampleColorAtViewportPoint(event.clientX, event.clientY) ?? lastColor;
      finish(picked, picked === null);
    };

    const handleContextMenu = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      finish(null, true);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(null, true);
      }
    };

    activeCancelFn = cancelOverlay;
    options?.signal?.addEventListener("abort", handleAbort, { once: true });
    overlay.addEventListener("mousemove", handleMove);
    overlay.addEventListener("mousedown", handleMouseDown);
    overlay.addEventListener("contextmenu", handleContextMenu);
    window.addEventListener("keydown", handleKeyDown, true);

    const mountRoot = document.querySelector(".editor-shell") ?? document.body;
    mountRoot.appendChild(overlay);
  });
}
