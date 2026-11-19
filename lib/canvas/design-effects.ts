import type { BlurEffect, DesignNodeStyle, EffectEntry, ShadowEffect } from "./design-node";

/** Split a CSS value on top-level commas, ignoring commas inside parentheses (e.g. rgba(...)). */
function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth < 0) return [];
    } else if (ch === "," && depth === 0) {
      parts.push(input.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return [];
  parts.push(input.slice(start).trim());
  return parts;
}

/** Tokenize a single CSS box-shadow layer on whitespace outside parentheses. */
function tokenizeShadowLayer(layer: string): string[] | null {
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < layer.length; i++) {
    const ch = layer[i];
    if (ch === "(") {
      depth++;
      current += ch;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) return null;
      current += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (depth !== 0) return null;
  if (current) tokens.push(current);
  return tokens;
}

const PX_OR_ZERO = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:px)?$/i;

function parsePxLength(token: string): number | null {
  const m = PX_OR_ZERO.exec(token);
  if (!m) return null;
  // Unitless non-zero numbers are invalid CSS lengths (only 0 may omit "px").
  if (!token.toLowerCase().endsWith("px") && Number(m[1]) !== 0) return null;
  return Number(m[1]);
}

function parseSingleShadowLayer(layer: string, index: number): ShadowEffect | null {
  const tokens = tokenizeShadowLayer(layer);
  if (!tokens || tokens.length < 2) return null;

  let inset = false;
  let color: string | null = null;
  const lengths: number[] = [];

  for (const token of tokens) {
    if (token.toLowerCase() === "inset") {
      if (inset) return null;
      inset = true;
      continue;
    }
    const len = parsePxLength(token);
    if (len !== null) {
      lengths.push(len);
      continue;
    }
    // Only one color token is valid per CSS box-shadow layer.
    if (color !== null) return null;
    color = token;
  }

  if (lengths.length < 2 || lengths.length > 4) return null;
  const [x, y, blur = 0, spread = 0] = lengths;
  if (blur < 0) return null;

  return {
    id: `fx-shadow-${index}`,
    type: inset ? "innerShadow" : "dropShadow",
    enabled: true,
    x,
    y,
    blur,
    spread,
    color: color ?? "currentColor",
  };
}

/**
 * Parse a CSS `box-shadow` string (single or comma-separated multi-layer, outer or `inset`)
 * into structured `ShadowEffect` entries. All-or-nothing across layers: if any layer uses
 * unsupported syntax (e.g. `rem` units), returns `[]` so callers preserve the raw CSS string.
 */
export function parseShadow(shadow: string): ShadowEffect[] {
  const raw = shadow.trim();
  if (!raw || raw.toLowerCase() === "none") return [];
  const layers = splitTopLevelCommas(raw);
  if (layers.length === 0) return [];

  const parsed: ShadowEffect[] = [];
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    if (!layer) return [];
    const effect = parseSingleShadowLayer(layer, i);
    if (!effect) return [];
    parsed.push(effect);
  }
  return parsed;
}

export function normalizeLegacyEffects(style: DesignNodeStyle): EffectEntry[] | undefined {
  if (Array.isArray(style.effects)) return style.effects;

  const effects: EffectEntry[] = [];
  if (style.shadow) effects.push(...parseShadow(style.shadow));
  if (typeof style.blur === "number" && style.blur > 0) {
    const layerBlur: BlurEffect = {
      id: "fx-blur-0",
      type: "layerBlur",
      enabled: true,
      radius: style.blur,
    };
    effects.push(layerBlur);
  }

  return effects.length > 0 ? effects : undefined;
}

export function shadowEffectsToCss(effects: EffectEntry[]): string | undefined {
  const shadows = effects
    .filter((effect): effect is ShadowEffect => effect.type === "dropShadow" || effect.type === "innerShadow")
    .filter((effect) => effect.enabled !== false)
    .map((effect) => {
      const inset = effect.type === "innerShadow" ? "inset " : "";
      return `${inset}${effect.x}px ${effect.y}px ${effect.blur}px ${effect.spread}px ${effect.color}`;
    });
  return shadows.length > 0 ? shadows.join(", ") : undefined;
}

export function blurEffectsToCss(effects: EffectEntry[]): {
  filter?: string;
  backdropFilter?: string;
} {
  const enabled = effects.filter((effect) => effect.enabled !== false);
  const layerBlur = enabled.find((effect): effect is BlurEffect => effect.type === "layerBlur");
  const backgroundBlur = enabled.find((effect): effect is BlurEffect => effect.type === "backgroundBlur");
  return {
    filter: layerBlur ? `blur(${layerBlur.radius}px)` : undefined,
    backdropFilter: backgroundBlur ? `blur(${backgroundBlur.radius}px)` : undefined,
  };
}
