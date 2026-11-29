/**
 * Pure sandboxed `srcDoc` builder for live animated canvas previews.
 *
 * Zero React or DOM dependencies so proof tests can import it directly under Node/tsx.
 * IMPORTANT: Callers MUST mount the returned HTML inside `<iframe sandbox="allow-scripts">`
 * (never adding `allow-same-origin` on `srcDoc` iframes).
 */

import { normalizeCodeLanguage } from "./unified-canvas-state";
import type { DesignSystemTokens } from "./generate-system";
import {
  buildDesignFontLinks,
  isWebFontFamily,
  renderFontLinkTags,
} from "./font-links";

const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const SAFE_RGB_COLOR_RE =
  /^rgba?\(\s*(?:\d{1,3}(?:\.\d+)?%?(?:\s*,\s*|\s+)){2}\d{1,3}(?:\.\d+)?%?(?:\s*(?:,|\/)\s*(?:0(?:\.\d+)?|\.\d+|1(?:\.0+)?|\d{1,3}%))?\s*\)$/i;
const SAFE_HSL_COLOR_RE =
  /^hsla?\(\s*\d{1,3}(?:\.\d+)?(?:deg|rad|grad|turn)?(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%(?:\s*,\s*|\s+)\d{1,3}(?:\.\d+)?%(?:\s*(?:,|\/)\s*(?:0(?:\.\d+)?|\.\d+|1(?:\.0+)?|\d{1,3}%))?\s*\)$/i;
const SAFE_FONT_FAMILY_PART_RE = /^[a-zA-Z0-9 _-]{1,64}$/;
const GENERIC_FONT_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
]);

function sanitizePreviewCssColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (
    SAFE_HEX_COLOR_RE.test(trimmed) ||
    SAFE_RGB_COLOR_RE.test(trimmed) ||
    SAFE_HSL_COLOR_RE.test(trimmed)
  ) {
    return trimmed;
  }
  return null;
}

function sanitizePreviewFontStack(
  value: unknown,
): { cssValue: string; webFamilies: string[] } | null {
  if (typeof value !== "string") return null;
  const rawParts = value.split(",");
  const safeParts: string[] = [];
  const webFamilies: string[] = [];
  const seenWeb = new Set<string>();

  for (const rawPart of rawParts) {
    const cleaned = rawPart.trim().replace(/^["']+|["']+$/g, "").trim();
    if (!cleaned || !SAFE_FONT_FAMILY_PART_RE.test(cleaned)) continue;
    const lower = cleaned.toLowerCase();
    if (GENERIC_FONT_FAMILIES.has(lower) || !cleaned.includes(" ")) {
      safeParts.push(cleaned);
    } else {
      safeParts.push(`'${cleaned}'`);
    }
    if (isWebFontFamily(cleaned) && !seenWeb.has(lower)) {
      seenWeb.add(lower);
      webFamilies.push(cleaned);
    }
    if (safeParts.length >= 6) break;
  }

  if (safeParts.length === 0) return null;
  return { cssValue: safeParts.join(", "), webFamilies };
}

function buildDesignTokensHeadInjection(
  designTokens?: DesignSystemTokens | null,
): string {
  if (!designTokens) return "";

  const vars: string[] = [];
  const addColor = (varName: string, raw: unknown) => {
    const safe = sanitizePreviewCssColor(raw);
    if (safe) vars.push(`  ${varName}: ${safe};`);
  };

  addColor("--studio-bg", designTokens.colors?.background);
  addColor("--studio-fg", designTokens.colors?.text);
  addColor("--studio-accent", designTokens.colors?.accent);
  addColor("--studio-surface", designTokens.colors?.surface);
  addColor("--studio-muted", designTokens.colors?.textMuted);
  addColor("--studio-border", designTokens.colors?.border);

  const webFamilies: string[] = [];
  const seenWeb = new Set<string>();
  const addWebFamilies = (families: string[]) => {
    for (const family of families) {
      const key = family.toLowerCase();
      if (!seenWeb.has(key)) {
        seenWeb.add(key);
        webFamilies.push(family);
      }
    }
  };

  const typography = designTokens.typography as
    | (DesignSystemTokens["typography"] & {
        displayFont?: string;
        bodyFont?: string;
      })
    | undefined;
  const baseFont = sanitizePreviewFontStack(typography?.fontFamily);
  const displayFont = sanitizePreviewFontStack(typography?.displayFont) ?? baseFont;
  const bodyFont = sanitizePreviewFontStack(typography?.bodyFont) ?? baseFont;

  if (displayFont) {
    vars.push(`  --studio-font-display: ${displayFont.cssValue};`);
    addWebFamilies(displayFont.webFamilies);
  }
  if (bodyFont) {
    vars.push(`  --studio-font-body: ${bodyFont.cssValue};`);
    addWebFamilies(bodyFont.webFamilies);
  }

  const parts: string[] = [];
  if (webFamilies.length > 0) {
    const fontLinks = renderFontLinkTags(buildDesignFontLinks(webFamilies));
    if (fontLinks) parts.push(fontLinks);
  }
  if (vars.length > 0) {
    parts.push(`<style id="__studio_eyes_tokens__">\n:root{\n${vars.join("\n")}\n}\n</style>`);
  }

  return parts.join("\n");
}

export const PREVIEW_BRIDGE_SOURCE_EVENT = "studio-preview:status";
export const PREVIEW_PAUSE_COMMAND_EVENT = "studio-preview:pause";

export const PREVIEW_IMPORT_MAP: Record<string, string> = {
  react: "https://esm.sh/react@19.1.0",
  "react-dom": "https://esm.sh/react-dom@19.1.0",
  "react-dom/client": "https://esm.sh/react-dom@19.1.0/client",
  "react/jsx-runtime": "https://esm.sh/react@19.1.0/jsx-runtime",
  "react/jsx-dev-runtime": "https://esm.sh/react@19.1.0/jsx-dev-runtime",
  "framer-motion": "https://esm.sh/framer-motion@12.6.3?external=react,react-dom",
  motion: "https://esm.sh/motion@12.6.3?external=react,react-dom",
  "motion/react": "https://esm.sh/motion@12.6.3/react?external=react,react-dom",
  "lucide-react": "https://esm.sh/lucide-react@0.475.0?external=react,react-dom",
  clsx: "https://esm.sh/clsx@2.1.1",
  "tailwind-merge": "https://esm.sh/tailwind-merge@3.0.2",
  gsap: "https://esm.sh/gsap@3.12.7",
  three: "https://esm.sh/three@0.174.0",
};

const CORE_SPECIFIERS = new Set(Object.keys(PREVIEW_IMPORT_MAP));

function mapBareSpecifier(specifier: string): string {
  if (
    CORE_SPECIFIERS.has(specifier) ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("@/") ||
    specifier.startsWith("http://") ||
    specifier.startsWith("https://") ||
    specifier.startsWith("data:") ||
    specifier.startsWith("blob:")
  ) {
    return specifier;
  }
  return `https://esm.sh/${specifier}?external=react,react-dom`;
}

/**
 * Normalizes Next.js/Vite component code for standalone in-browser ESM execution:
 * - removes `"use client"` directives
 * - removes CSS/SCSS/LESS side-effect imports (no bundler CSS loader in sandbox)
 * - rewrites bare npm specifiers outside `PREVIEW_IMPORT_MAP` to `esm.sh` with pinned React externals
 */
export function rewritePreviewImports(source: string): string {
  const withoutUseClient = source.replace(/^\s*(['"])use client\1;?\s*(?:\r?\n|$)/gm, "");
  const withoutCssImports = withoutUseClient.replace(
    /^\s*import\s+(['"])[^'"]+\.(?:css|scss|sass|less)\1;?\s*$/gm,
    ""
  );
  return withoutCssImports
    .replace(
      /(\b(?:import|export)\b[\s\S]*?\bfrom\s*)(['"])([^'"]+)\2/g,
      (_m, prefix: string, quote: string, spec: string) =>
        `${prefix}${quote}${mapBareSpecifier(spec)}${quote}`
    )
    .replace(
      /(^\s*import\s+)(['"])([^'"]+)\2(\s*;?)/gm,
      (_m, prefix: string, quote: string, spec: string, tail: string) =>
        `${prefix}${quote}${mapBareSpecifier(spec)}${quote}${tail}`
    );
}

/** Safely embeds any string into a `<script>` body without `</script>` breakout. */
function serializeForInlineScript(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function buildPreviewBridgeScript(): string {
  return `<script>
(function(){
  var PAUSE_STYLE_ID="__studio_preview_pause__";
  function makeMemStore(){
    var d={};
    return {
      get length(){return Object.keys(d).length;},
      clear:function(){d={};},
      getItem:function(k){k=String(k);return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null;},
      key:function(i){return Object.keys(d)[i]||null;},
      removeItem:function(k){delete d[String(k)];},
      setItem:function(k,v){d[String(k)]=String(v);}
    };
  }
  ["localStorage","sessionStorage"].forEach(function(prop){
    try{var _=window[prop];}catch(_err){
      try{Object.defineProperty(window,prop,{configurable:true,enumerable:true,value:makeMemStore()});}catch(_e2){}
    }
  });
  function postStatus(status,message){
    try{
      window.parent.postMessage({type:${JSON.stringify(PREVIEW_BRIDGE_SOURCE_EVENT)},status:status,message:message||""},"*");
    }catch(_e){}
  }
  function showError(message){
    postStatus("error",String(message||"Preview error"));
  }
  window.__studioPreviewReady=function(){postStatus("ready","");};
  window.__studioPreviewError=showError;
  window.addEventListener("error",function(ev){
    showError(ev&&ev.message?ev.message:"Uncaught script error");
  });
  window.addEventListener("unhandledrejection",function(ev){
    var reason=ev&&ev.reason;
    showError(reason&&reason.message?reason.message:String(reason||"Unhandled rejection"));
  });
  function applyPause(paused){
    var existing=document.getElementById(PAUSE_STYLE_ID);
    if(paused){
      if(!existing&&document.head){
        var st=document.createElement("style");
        st.id=PAUSE_STYLE_ID;
        st.textContent="*,*::before,*::after{animation-play-state:paused!important;transition-property:none!important;}";
        document.head.appendChild(st);
      }
    }else if(existing){
      existing.remove();
    }
    if(typeof document.getAnimations==="function"){
      var anims=document.getAnimations();
      for(var i=0;i<anims.length;i++){
        try{ if(paused) anims[i].pause(); else anims[i].play(); }catch(_e){}
      }
    }
  }
  window.addEventListener("message",function(ev){
    var data=ev&&ev.data;
    if(!data||typeof data!=="object") return;
    if(data.type===${JSON.stringify(PREVIEW_PAUSE_COMMAND_EVENT)}){
      applyPause(Boolean(data.paused));
    }
  });
})();
</script>`;
}

function injectBridgeIntoHtmlDocument(rawHtml: string, bridge: string): string {
  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head[^>]*>/i, (tag) => `${tag}\n${bridge}`);
  }
  if (/<\/head>/i.test(rawHtml)) {
    return rawHtml.replace(/<\/head>/i, `${bridge}\n</head>`);
  }
  if (/<body[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<body[^>]*>/i, (tag) => `${tag}\n${bridge}`);
  }
  if (/<html[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<html[^>]*>/i, (tag) => `${tag}\n<head>${bridge}</head>`);
  }
  return `${bridge}\n${rawHtml}`;
}

function themeColors(theme: "light" | "dark") {
  return theme === "dark"
    ? { bg: "#161618", fg: "#F4F4F5" }
    : { bg: "#FFFFFF", fg: "#18181B" };
}

function extractFirstKeyframeName(cssText: string): string | null {
  const match = /@keyframes\s+([a-zA-Z_-][a-zA-Z0-9_-]*)/i.exec(cssText);
  return match?.[1] ?? null;
}

export type PreviewDocumentResult = {
  kind: "empty" | "html" | "svg" | "css" | "module";
  html: string;
};

/** Builds a self-contained sandbox `srcDoc` document for any previewable `CodeItem`. */
export function buildCodePreviewSrcDoc({
  content,
  language,
  theme = "light",
  designTokens,
}: {
  content: string;
  language: string;
  theme?: "light" | "dark";
  designTokens?: DesignSystemTokens | null;
}): PreviewDocumentResult {
  const trimmed = content.trim();
  if (!trimmed) {
    return { kind: "empty", html: "" };
  }

  const lang = normalizeCodeLanguage(language);
  const bridge = buildPreviewBridgeScript();
  const tokensHead = buildDesignTokensHeadInjection(designTokens);
  const tokensBlock = tokensHead ? `${tokensHead}\n` : "";
  const colors = themeColors(theme);

  if (lang === "html") {
    const isFullDoc = /<!doctype\b|<html[\s>]/i.test(trimmed);
    if (isFullDoc) {
      return {
        kind: "html",
        html: injectBridgeIntoHtmlDocument(
          trimmed,
          tokensHead ? `${tokensHead}\n${bridge}` : bridge,
        ),
      };
    }
    return {
      kind: "html",
      html: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>
<style>
*,*::before,*::after{box-sizing:border-box;}
html,body{margin:0;padding:0;min-height:100%;background:${colors.bg};color:${colors.fg};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased;}
</style>
${tokensBlock}${bridge}
</head>
<body>
${trimmed}
<script>window.__studioPreviewReady&&window.__studioPreviewReady();</script>
</body>
</html>`,
    };
  }

  if (lang === "svg") {
    return {
      kind: "svg",
      html: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>
html,body{margin:0;padding:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:${colors.bg};color:${colors.fg};overflow:hidden;}
svg{max-width:100%;max-height:100%;display:block;}
</style>
${tokensBlock}${bridge}
</head>
<body>
${trimmed}
<script>window.__studioPreviewReady&&window.__studioPreviewReady();</script>
</body>
</html>`,
    };
  }

  if (lang === "css") {
    const keyframe = extractFirstKeyframeName(trimmed);
    const safeCss = trimmed.replace(/<\/style/gi, "<\\/style");
    const stageMarkup = keyframe
      ? `<div class="__studio_css_stage"><div style="width:96px;height:96px;border-radius:16px;background:linear-gradient(135deg,#4B57DB,#818CF8);animation:${keyframe} 2s ease-in-out infinite;"></div><p style="margin:12px 0 0;font:11.5px/1.4 ui-monospace,monospace;opacity:0.7;">@keyframes ${keyframe}</p></div>`
      : `<div class="preview-box preview card surface">CSS Preview</div>`;
    return {
      kind: "css",
      html: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>
html,body{margin:0;padding:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;background:${colors.bg};color:${colors.fg};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
.__studio_css_stage{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;}
</style>
${tokensBlock}<style>${safeCss}</style>
${bridge}
</head>
<body>
${stageMarkup}
<script>window.__studioPreviewReady&&window.__studioPreviewReady();</script>
</body>
</html>`,
    };
  }

  // TSX / JSX / JS / TS ESM module runner with pinned React 19 + Sucrase transform
  const rewritten = rewritePreviewImports(trimmed);
  const serializedSource = serializeForInlineScript(rewritten);
  const isTs = lang === "tsx" || lang === "typescript";
  const isJsx = lang === "tsx" || lang === "jsx";
  const importMapJson = serializeForInlineScript(
    JSON.stringify({ imports: PREVIEW_IMPORT_MAP })
  );

  return {
    kind: "module",
    html: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<script type="importmap">${JSON.parse(importMapJson)}</script>
<script src="https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4"></script>
<style>
*,*::before,*::after{box-sizing:border-box;}
html,body{margin:0;padding:0;min-height:100%;background:${colors.bg};color:${colors.fg};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;-webkit-font-smoothing:antialiased;}
#root{min-height:100vh;width:100%;}
</style>
${tokensBlock}${bridge}
</head>
<body>
<div id="root"></div>
<script type="module">
import React from "react";
import { createRoot } from "react-dom/client";
import { transform } from "https://esm.sh/sucrase@3.35.0";

const rawSource = ${serializedSource};
const transforms = ${JSON.stringify(
      isTs ? (isJsx ? ["typescript", "jsx"] : ["typescript"]) : isJsx ? ["jsx"] : []
    )};

class PreviewErrorBoundary extends React.Component {
  constructor(props){
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error){
    return { error };
  }
  componentDidCatch(error){
    window.__studioPreviewError && window.__studioPreviewError(error && error.message ? error.message : String(error));
  }
  render(){
    if(this.state.error){
      return React.createElement("div",{style:{padding:16,fontFamily:"ui-monospace,monospace",fontSize:12,color:"#EF4444"}},String(this.state.error.message||this.state.error));
    }
    return this.props.children;
  }
}

function pickComponent(mod){
  if(!mod || typeof mod !== "object") return null;
  const preferred = ["default","App","Page","Demo","Preview"];
  for(const key of preferred){
    const candidate = mod[key];
    if(typeof candidate === "function" || (candidate && typeof candidate === "object" && "$$typeof" in candidate)){
      return candidate;
    }
  }
  for(const key of Object.keys(mod)){
    if(/^[A-Z]/.test(key)){
      const candidate = mod[key];
      if(typeof candidate === "function" || (candidate && typeof candidate === "object" && "$$typeof" in candidate)){
        return candidate;
      }
    }
  }
  return null;
}

(async () => {
  try {
    const compiled = transforms.length > 0
      ? transform(rawSource, { transforms, jsxRuntime: "automatic", production: true }).code
      : rawSource;
    const blob = new Blob([compiled], { type: "text/javascript" });
    const blobUrl = URL.createObjectURL(blob);
    let mod;
    try {
      mod = await import(blobUrl);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
    const Comp = pickComponent(mod);
    if(Comp){
      const root = createRoot(document.getElementById("root"));
      const el = typeof Comp === "function" ? React.createElement(Comp) : Comp;
      root.render(React.createElement(PreviewErrorBoundary, null, el));
    }
    window.__studioPreviewReady && window.__studioPreviewReady();
  } catch (err) {
    window.__studioPreviewError && window.__studioPreviewError(err && err.message ? err.message : String(err));
  }
})();
</script>
</body>
</html>`,
  };
}

/**
 * Only allow `allow-same-origin` on cross-origin live URLs (e.g. external sites or
 * another localhost port); never add `allow-same-origin` on same-origin URLs or `srcDoc`.
 */
export function isCrossOriginPreviewUrl(url: string, currentOrigin?: string): boolean {
  if (!currentOrigin) return true;
  try {
    return new URL(url).origin !== new URL(currentOrigin).origin;
  } catch {
    return false;
  }
}
