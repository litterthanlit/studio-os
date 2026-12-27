import {
  BRIDGE_HANDSHAKE_TYPE,
  PREVIEW_BRIDGE_PROTOCOL_VERSION,
  type PreviewMode,
  type PreviewTheme,
} from "./protocol";
import {
  DEFAULT_SOURCE_ATTRS,
  SAFE_ATTR_NAME_RE,
  type SourceAttributeNames,
} from "./source-map";

export interface SandboxBridgeOptions {
  initialMode?: PreviewMode;
  initialTheme?: PreviewTheme;
  attrs?: SourceAttributeNames;
  dynamicHtmlAttr?: string;
}

function serializeScriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function pickSafeAttr(candidate: string | undefined, fallback: string): string {
  return candidate && SAFE_ATTR_NAME_RE.test(candidate) ? candidate : fallback;
}

/**
 * Builds the zero-dependency bridge script injected inside an opaque-origin
 * sandboxed `srcdoc` iframe (`sandbox="allow-scripts allow-forms"`, NO `allow-same-origin`).
 *
 * Compatible with PR #242's `MessageChannel` handshake: if a host runtime already
 * places a `MessagePort` on `window.__STUDIO_BRIDGE_PORT__`, the bridge adopts it;
 * otherwise it creates a fresh `MessageChannel` and transfers `port2` to `window.parent`.
 * The port stays open for live mode, theme (`colorScheme`, `data-theme`, `matchMedia`,
 * and `@media (prefers-color-scheme)` rules), and CSS edits without reloading the iframe.
 */
export function buildSandboxBridgeScript(
  options: SandboxBridgeOptions = {},
): string {
  const initialMode: PreviewMode = options.initialMode ?? "interact";
  const initialTheme: PreviewTheme = options.initialTheme ?? "light";
  const sourceAttr = pickSafeAttr(
    options.attrs?.sourceAttr,
    DEFAULT_SOURCE_ATTRS.sourceAttr,
  );
  const keyAttr = pickSafeAttr(
    options.attrs?.keyAttr,
    DEFAULT_SOURCE_ATTRS.keyAttr,
  );
  const dynamicAttr = pickSafeAttr(
    options.dynamicHtmlAttr,
    "data-studio-dynamic-html",
  );

  const config = serializeScriptJson({
    handshakeType: BRIDGE_HANDSHAKE_TYPE,
    protocolVersion: PREVIEW_BRIDGE_PROTOCOL_VERSION,
    initialMode,
    initialTheme,
    sourceAttr,
    keyAttr,
    dynamicAttr,
  });

  return `(function () {
  "use strict";
  if (window.__STUDIO_PREVIEW_BRIDGE_INSTALLED__) return;
  window.__STUDIO_PREVIEW_BRIDGE_INSTALLED__ = true;

  var CFG = ${config};
  var mode = CFG.initialMode;
  var theme = CFG.initialTheme;
  var highlightScope = "all";
  var selectedEl = null;
  var selectedSourceId = null;
  var selectedKey = null;
  var rafId = 0;
  var editStyleEl = null;
  var uiStyleEl = null;
  var overlayEl = null;
  var MAX_TWINS = 10000;
  var MAX_TWIN_RECTS = 100;

  var COLOR_SCHEME_RE = /\\(\\s*prefers-color-scheme\\s*:\\s*(dark|light)\\s*\\)/gi;
  var hasWeakMap = typeof WeakMap === "function";
  var originalStyleText = hasWeakMap ? new WeakMap() : null;
  var originalMediaAttr = hasWeakMap ? new WeakMap() : null;
  var originalRuleMedia = hasWeakMap ? new WeakMap() : null;
  var trackedMediaLists = [];

  var INTERACTIVE_TAGS = {
    button: 1, a: 1, input: 1, textarea: 1, select: 1, option: 1, label: 1, details: 1, summary: 1
  };
  var DECORATIVE_TAGS = {
    span: 1, svg: 1, path: 1, circle: 1, rect: 1, line: 1, polyline: 1, polygon: 1,
    g: 1, strong: 1, em: 1, small: 1, b: 1, i: 1, img: 1
  };
  var BUBBLE_HOSTS = { button: 1, a: 1 };

  function escapeAttr(val) {
    return String(val).replace(/\\\\/g, "\\\\\\\\").replace(/"/g, '\\\\"');
  }

  function hasColorSchemeQuery(text) {
    COLOR_SCHEME_RE.lastIndex = 0;
    var found = COLOR_SCHEME_RE.test(String(text));
    COLOR_SCHEME_RE.lastIndex = 0;
    return found;
  }

  function rewriteColorSchemeQuery(text, activeTheme) {
    COLOR_SCHEME_RE.lastIndex = 0;
    return String(text).replace(COLOR_SCHEME_RE, function (_, scheme) {
      return scheme.toLowerCase() === activeTheme ? "(min-width: 0px)" : "(min-width: 999999px)";
    });
  }

  // Live window.matchMedia wrapper for prefers-color-scheme queries (no iframe reload).
  var origMatchMedia = typeof window.matchMedia === "function" ? window.matchMedia.bind(window) : null;
  if (origMatchMedia) {
    window.matchMedia = function studioMatchMedia(query) {
      var rawQuery = String(query);
      if (!hasColorSchemeQuery(rawQuery)) {
        return origMatchMedia(rawQuery);
      }
      var listeners = [];
      var onchangeHandler = null;
      var tracked = false;
      function computeMatches() {
        return origMatchMedia(rewriteColorSchemeQuery(rawQuery, theme)).matches;
      }
      var lastMatches = computeMatches();

      function syncTracking() {
        var shouldTrack = listeners.length > 0 || typeof onchangeHandler === "function";
        if (shouldTrack && !tracked) {
          tracked = true;
          lastMatches = computeMatches();
          trackedMediaLists.push(entry);
        } else if (!shouldTrack && tracked) {
          tracked = false;
          var idx = trackedMediaLists.indexOf(entry);
          if (idx !== -1) trackedMediaLists.splice(idx, 1);
        }
      }

      var mql = {
        media: rawQuery,
        get matches() {
          return computeMatches();
        },
        get onchange() {
          return onchangeHandler;
        },
        set onchange(fn) {
          onchangeHandler = typeof fn === "function" ? fn : null;
          syncTracking();
        },
        addEventListener: function (type, fn) {
          if (type !== "change" || typeof fn !== "function") return;
          if (listeners.indexOf(fn) === -1) listeners.push(fn);
          syncTracking();
        },
        removeEventListener: function (type, fn) {
          if (type !== "change") return;
          var idx = listeners.indexOf(fn);
          if (idx !== -1) listeners.splice(idx, 1);
          syncTracking();
        },
        addListener: function (fn) {
          if (typeof fn !== "function") return;
          if (listeners.indexOf(fn) === -1) listeners.push(fn);
          syncTracking();
        },
        removeListener: function (fn) {
          var idx = listeners.indexOf(fn);
          if (idx !== -1) listeners.splice(idx, 1);
          syncTracking();
        },
        dispatchEvent: function (ev) {
          if (typeof onchangeHandler === "function") onchangeHandler.call(mql, ev);
          var copy = listeners.slice();
          for (var i = 0; i < copy.length; i += 1) {
            copy[i].call(mql, ev);
          }
          return true;
        }
      };

      var entry = {
        mql: mql,
        notifyIfChanged: function () {
          var nextMatches = computeMatches();
          if (nextMatches === lastMatches) return;
          lastMatches = nextMatches;
          var ev = { type: "change", matches: nextMatches, media: rawQuery };
          try {
            mql.dispatchEvent(ev);
          } catch (_) {}
        }
      };

      return mql;
    };
  }

  function syncCssRules(rules, activeTheme) {
    if (!rules) return;
    for (var i = 0; i < rules.length; i += 1) {
      var rule = rules[i];
      if (!rule) continue;
      if (rule.media && typeof rule.media.mediaText === "string") {
        var origMedia = originalRuleMedia ? originalRuleMedia.get(rule) : null;
        if (!origMedia && hasColorSchemeQuery(rule.media.mediaText)) {
          origMedia = rule.media.mediaText;
          if (originalRuleMedia) originalRuleMedia.set(rule, origMedia);
        }
        if (origMedia) {
          try {
            rule.media.mediaText = rewriteColorSchemeQuery(origMedia, activeTheme);
          } catch (_) {}
        }
      }
      if (rule.cssRules) {
        syncCssRules(rule.cssRules, activeTheme);
      }
    }
  }

  function syncThemeStylesheets(activeTheme) {
    // 1. Update inline <style> tags (except bridge-owned style tags) using cached original source.
    var styles = document.querySelectorAll("style");
    for (var s = 0; s < styles.length; s += 1) {
      var styleEl = styles[s];
      if (styleEl === editStyleEl || styleEl === uiStyleEl) {
        continue;
      }
      var cached = originalStyleText ? originalStyleText.get(styleEl) : null;
      var currentText = styleEl.textContent || "";
      if (cached === undefined || cached === null) {
        if (hasColorSchemeQuery(currentText)) {
          cached = currentText;
          if (originalStyleText) originalStyleText.set(styleEl, cached);
        }
      }
      if (cached) {
        var rewritten = rewriteColorSchemeQuery(cached, activeTheme);
        if (styleEl.textContent !== rewritten) {
          styleEl.textContent = rewritten;
        }
      }
    }

    // 2. Update media attributes on <style media="..."> and <link media="...">.
    var mediaNodes = document.querySelectorAll("style[media], link[media]");
    for (var m = 0; m < mediaNodes.length; m += 1) {
      var node = mediaNodes[m];
      var origAttr = originalMediaAttr ? originalMediaAttr.get(node) : null;
      var currentAttr = node.getAttribute("media") || "";
      if (origAttr === undefined || origAttr === null) {
        if (hasColorSchemeQuery(currentAttr)) {
          origAttr = currentAttr;
          if (originalMediaAttr) originalMediaAttr.set(node, origAttr);
        }
      }
      if (origAttr) {
        var nextAttr = rewriteColorSchemeQuery(origAttr, activeTheme);
        if (currentAttr !== nextAttr) {
          node.setAttribute("media", nextAttr);
        }
      }
    }

    // 3. Update accessible CSSMediaRule entries in non-inline stylesheets (e.g. blob: <link>).
    if (document.styleSheets) {
      for (var k = 0; k < document.styleSheets.length; k += 1) {
        var sheet = document.styleSheets[k];
        if (sheet.ownerNode && originalStyleText && originalStyleText.has(sheet.ownerNode)) {
          continue;
        }
        try {
          if (sheet.cssRules) {
            syncCssRules(sheet.cssRules, activeTheme);
          }
        } catch (_) {
          // Cross-origin stylesheet; ignore safely.
        }
      }
    }
  }

  function isInteractiveEl(el) {
    if (!el || el.nodeType !== 1) return false;
    var tag = el.tagName.toLowerCase();
    if (INTERACTIVE_TAGS[tag]) return true;
    var role = el.getAttribute("role");
    if (role === "button" || role === "link" || role === "checkbox" || role === "switch" || role === "tab") {
      return true;
    }
    var tabIndex = el.getAttribute("tabindex");
    return tabIndex !== null && tabIndex !== "-1";
  }

  function toRect(el) {
    var r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left * 10) / 10,
      y: Math.round(r.top * 10) / 10,
      width: Math.max(0, Math.round(r.width * 10) / 10),
      height: Math.max(0, Math.round(r.height * 10) / 10)
    };
  }

  function readComputed(el) {
    var cs = window.getComputedStyle(el);
    return {
      padding: cs.padding || "0px",
      radius: cs.borderRadius || "0px",
      backgroundColor: cs.backgroundColor || "transparent",
      color: cs.color || "inherit",
      fontSize: cs.fontSize || "14px",
      fontWeight: cs.fontWeight || "400",
      height: cs.height || "auto"
    };
  }

  function isInsideDynamicHtml(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof el.closest === "function") {
      try {
        return Boolean(el.closest("[" + CFG.dynamicAttr + '="true"]'));
      } catch (_) {}
    }
    var cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.getAttribute(CFG.dynamicAttr) === "true") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function queryAllTwins(sourceId) {
    if (!sourceId) return [];
    try {
      var selector = "[" + CFG.sourceAttr + '="' + escapeAttr(sourceId) + '"]';
      return document.querySelectorAll(selector);
    } catch (_) {
      return [];
    }
  }

  function ensureStyleTag() {
    if (!editStyleEl || !editStyleEl.isConnected) {
      editStyleEl = document.createElement("style");
      editStyleEl.setAttribute("data-studio-bridge-edits", "true");
      (document.head || document.documentElement).appendChild(editStyleEl);
    }
    return editStyleEl;
  }

  function ensureUiStyleTag() {
    if (!uiStyleEl || !uiStyleEl.isConnected) {
      uiStyleEl = document.createElement("style");
      uiStyleEl.setAttribute("data-studio-bridge-ui", "true");
      // Mobile WebKit / iOS Safari only dispatches synthetic click on non-interactive
      // elements when cursor is pointer (which also inherits cleanly into Shadow DOM).
      uiStyleEl.textContent =
        'html[data-studio-bridge-mode="edit"], html[data-studio-bridge-mode="edit"] * { cursor: pointer !important; }';
      (document.head || document.documentElement).appendChild(uiStyleEl);
    }
    return uiStyleEl;
  }

  function ensureOverlay() {
    if (!overlayEl || !overlayEl.isConnected) {
      overlayEl = document.createElement("div");
      overlayEl.setAttribute("data-studio-bridge-overlay", "true");
      overlayEl.style.cssText =
        "position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;";
      (document.body || document.documentElement).appendChild(overlayEl);
    }
    return overlayEl;
  }

  function clearOverlay() {
    if (overlayEl && overlayEl.isConnected) {
      overlayEl.textContent = "";
    }
  }

  function renderOverlayBox(overlay, rect, isPrimary) {
    var box = document.createElement("div");
    box.style.position = "fixed";
    box.style.left = rect.x + "px";
    box.style.top = rect.y + "px";
    box.style.width = rect.width + "px";
    box.style.height = rect.height + "px";
    box.style.pointerEvents = "none";
    box.style.boxSizing = "border-box";
    box.style.borderRadius = "4px";
    if (isPrimary) {
      box.style.border = "2px solid #4B57DB";
      box.style.background = "rgba(75, 87, 219, 0.08)";
    } else {
      box.style.border = "1.5px dashed rgba(75, 87, 219, 0.65)";
      box.style.background = "rgba(75, 87, 219, 0.03)";
    }
    overlay.appendChild(box);
  }

  function refreshOverlay(notifyParent) {
    if (mode !== "edit" || !selectedEl || !selectedEl.isConnected) {
      clearOverlay();
      return;
    }
    var overlay = ensureOverlay();
    overlay.textContent = "";
    var targetRect = toRect(selectedEl);
    var twins = selectedSourceId ? queryAllTwins(selectedSourceId) : [];
    var twinRects = [];
    for (var i = 0; i < twins.length && twinRects.length < MAX_TWIN_RECTS; i += 1) {
      if (isInsideDynamicHtml(twins[i])) continue;
      var r = toRect(twins[i]);
      twinRects.push(r);
      if (twins[i] !== selectedEl && highlightScope === "all") {
        renderOverlayBox(overlay, r, false);
      }
    }
    renderOverlayBox(overlay, targetRect, true);

    if (notifyParent && port) {
      port.postMessage({
        type: "scroll-or-resize",
        targetRect: targetRect,
        twinRects: twinRects
      });
    }
  }

  function scheduleRefresh(notifyParent) {
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(function () {
      rafId = 0;
      refreshOverlay(notifyParent);
    });
  }

  function applyThemeLive(nextTheme) {
    theme = nextTheme === "dark" ? "dark" : "light";
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    syncThemeStylesheets(theme);
    var listCopy = trackedMediaLists.slice();
    for (var i = 0; i < listCopy.length; i += 1) {
      listCopy[i].notifyIfChanged();
    }
    try {
      window.dispatchEvent(new CustomEvent("studio-theme-change", { detail: { theme: theme } }));
    } catch (_) {}
  }

  function inspectEventTarget(event) {
    var path = typeof event.composedPath === "function" ? event.composedPath() : [event.target];
    var inShadowDom = false;
    for (var p = 0; p < path.length; p += 1) {
      if (typeof ShadowRoot !== "undefined" && path[p] instanceof ShadowRoot) {
        inShadowDom = true;
        break;
      }
    }
    var rawEl = null;
    for (var q = 0; q < path.length; q += 1) {
      if (path[q] && path[q].nodeType === 1) {
        rawEl = path[q];
        break;
      }
    }
    if (!rawEl && event.target && event.target.nodeType === 1) {
      rawEl = event.target;
    }
    if (!rawEl) return null;
    if (overlayEl && (rawEl === overlayEl || overlayEl.contains(rawEl))) return null;

    var tag = rawEl.tagName.toLowerCase();
    var rawSourceAttr = rawEl.getAttribute(CFG.sourceAttr);
    var rawKeyAttr = rawEl.getAttribute(CFG.keyAttr);
    var hasDynamic = rawEl.getAttribute(CFG.dynamicAttr) === "true";
    var decorativeTarget = Boolean(DECORATIVE_TAGS[tag]) && !isInteractiveEl(rawEl);

    var hasDynamicAncestor = hasDynamic;
    var ancestors = [];
    var cur = rawEl.parentElement;
    var depth = 0;
    while (cur) {
      var ancDynamic = cur.getAttribute(CFG.dynamicAttr) === "true";
      if (ancDynamic) hasDynamicAncestor = true;
      if (depth < 32) {
        var ancTag = cur.tagName.toLowerCase();
        ancestors.push({
          tag: ancTag,
          sourceAttr: cur.getAttribute(CFG.sourceAttr),
          instanceKey: cur.getAttribute(CFG.keyAttr),
          interactive: isInteractiveEl(cur),
          hasDynamicHtml: ancDynamic
        });
      }
      cur = cur.parentElement;
      depth += 1;
    }

    // Fail-closed: any element at or inside a dynamic HTML island is always uneditable,
    // even if a descendant carries a valid source attribute.
    var hasUnmappedInnerHtml = hasDynamicAncestor;

    // Determine display element & twin metrics (parent resolver remains authoritative).
    var resolvedEl = rawEl;
    var resolvedSource = rawSourceAttr;
    var resolvedKey = rawKeyAttr;

    if (!inShadowDom && !hasUnmappedInnerHtml && !rawSourceAttr && decorativeTarget) {
      var walk = rawEl.parentElement;
      var blockedByInteractive = false;
      while (walk) {
        var walkSrc = walk.getAttribute(CFG.sourceAttr);
        var walkTag = walk.tagName.toLowerCase();
        if (walk.getAttribute(CFG.dynamicAttr) === "true") break;
        if (walkSrc) {
          if (!blockedByInteractive && BUBBLE_HOSTS[walkTag]) {
            resolvedEl = walk;
            resolvedSource = walkSrc;
            resolvedKey = walk.getAttribute(CFG.keyAttr);
          }
          break;
        }
        if (isInteractiveEl(walk)) {
          blockedByInteractive = true;
        }
        walk = walk.parentElement;
      }
    }

    var twinList = !inShadowDom && !hasUnmappedInnerHtml && resolvedSource ? queryAllTwins(resolvedSource) : [];
    var totalTwins = 0;
    var twinRects = [];
    var matchingKeys = 0;
    for (var i = 0; i < twinList.length && totalTwins < MAX_TWINS; i += 1) {
      var twinEl = twinList[i];
      if (isInsideDynamicHtml(twinEl)) continue;
      totalTwins += 1;
      if (twinRects.length < MAX_TWIN_RECTS) {
        twinRects.push(toRect(twinEl));
      }
      if (resolvedKey && twinEl.getAttribute(CFG.keyAttr) === resolvedKey) {
        matchingKeys += 1;
      }
    }
    var duplicateKeyCount = resolvedKey && matchingKeys > 1 ? matchingKeys - 1 : 0;

    selectedEl = resolvedEl;
    selectedSourceId = inShadowDom || hasUnmappedInnerHtml ? null : resolvedSource;
    selectedKey = resolvedKey;
    highlightScope = "all";

    return {
      targetRect: toRect(resolvedEl),
      twinRects: twinRects,
      rawSourceAttr: rawSourceAttr,
      sourceAttr: resolvedSource,
      instanceKey: resolvedKey,
      duplicateKeyCount: duplicateKeyCount,
      twinCount: totalTwins,
      inShadowDom: inShadowDom,
      hasUnmappedInnerHtml: hasUnmappedInnerHtml,
      decorativeTarget: decorativeTarget,
      tag: tag,
      computedSnapshot: readComputed(resolvedEl),
      ancestors: ancestors
    };
  }

  var touchStartPos = null;
  var lastTouchSelectAt = 0;

  function selectFromEvent(event) {
    if (document.activeElement && typeof document.activeElement.blur === "function") {
      document.activeElement.blur();
    }
    var selection = inspectEventTarget(event);
    if (!selection) return;
    refreshOverlay(false);
    if (port) {
      port.postMessage({ type: "element-selected", selection: selection });
    }
  }

  function onEditTouchStart(event) {
    if (!event.touches || event.touches.length !== 1) {
      touchStartPos = null;
      return;
    }
    var t = event.touches[0];
    touchStartPos = { x: t.clientX, y: t.clientY, at: Date.now() };
  }

  function onEditTouchEnd(event) {
    var start = touchStartPos;
    touchStartPos = null;
    if (!start || !event.changedTouches || event.changedTouches.length === 0) {
      return;
    }
    var t = event.changedTouches[0];
    var dx = Math.abs(t.clientX - start.x);
    var dy = Math.abs(t.clientY - start.y);
    var elapsed = Date.now() - start.at;
    // Allow normal touch scrolling when finger moved; select only on deliberate tap.
    if (dx > 10 || dy > 10 || elapsed > 600) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    lastTouchSelectAt = Date.now();
    selectFromEvent(event);
  }

  function onEditClick(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    if (Date.now() - lastTouchSelectAt < 450) {
      return;
    }
    selectFromEvent(event);
  }

  function onEditSubmit(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function onEditFocusIn(event) {
    var target = event.target;
    if (target && typeof target.blur === "function") {
      target.blur();
    }
  }

  function onViewportChange() {
    if (mode === "edit" && selectedEl) {
      scheduleRefresh(true);
    }
  }

  function setModeLive(nextMode) {
    var normalized = nextMode === "edit" ? "edit" : "interact";
    if (normalized === mode) {
      if (port) port.postMessage({ type: "mode-ack", mode: mode, theme: theme });
      return;
    }
    mode = normalized;
    document.documentElement.dataset.studioBridgeMode = mode;
    if (mode === "edit") {
      document.addEventListener("touchstart", onEditTouchStart, { capture: true, passive: true });
      document.addEventListener("touchend", onEditTouchEnd, { capture: true, passive: false });
      document.addEventListener("click", onEditClick, true);
      document.addEventListener("submit", onEditSubmit, true);
      document.addEventListener("focusin", onEditFocusIn, true);
      window.addEventListener("scroll", onViewportChange, { capture: true, passive: true });
      window.addEventListener("resize", onViewportChange, { passive: true });
      refreshOverlay(false);
    } else {
      touchStartPos = null;
      document.removeEventListener("touchstart", onEditTouchStart, true);
      document.removeEventListener("touchend", onEditTouchEnd, true);
      document.removeEventListener("click", onEditClick, true);
      document.removeEventListener("submit", onEditSubmit, true);
      document.removeEventListener("focusin", onEditFocusIn, true);
      window.removeEventListener("scroll", onViewportChange, true);
      window.removeEventListener("resize", onViewportChange);
      clearOverlay();
    }
    if (port) {
      port.postMessage({ type: "mode-ack", mode: mode, theme: theme });
    }
  }

  function handleParentMessage(event) {
    var msg = event.data;
    if (!msg || typeof msg !== "object") return;
    switch (msg.type) {
      case "set-mode":
        setModeLive(msg.mode);
        break;
      case "set-theme":
        applyThemeLive(msg.theme);
        if (port) port.postMessage({ type: "mode-ack", mode: mode, theme: theme });
        break;
      case "apply-edits":
        if (typeof msg.css === "string") {
          ensureStyleTag().textContent = msg.css;
          scheduleRefresh(true);
        }
        break;
      case "select-clear":
        selectedEl = null;
        selectedSourceId = null;
        selectedKey = null;
        clearOverlay();
        break;
      case "highlight-scope":
        highlightScope = msg.scope === "only-this" ? "only-this" : "all";
        if (typeof msg.sourceId === "string") selectedSourceId = msg.sourceId;
        if (typeof msg.instanceKey === "string" || msg.instanceKey === null) {
          selectedKey = msg.instanceKey;
        }
        refreshOverlay(false);
        break;
      default:
        break;
    }
  }

  // Initialize theme, edit UI style, and mode immediately without reloading.
  ensureUiStyleTag();
  applyThemeLive(theme);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      syncThemeStylesheets(theme);
    }, { once: true });
  }
  if (mode === "edit") {
    mode = "interact";
    setModeLive("edit");
  } else {
    document.documentElement.dataset.studioBridgeMode = mode;
  }

  // Establish or adopt private MessageChannel port (kept open for live session).
  var port = null;
  if (window.__STUDIO_BRIDGE_PORT__ && typeof window.__STUDIO_BRIDGE_PORT__.postMessage === "function") {
    port = window.__STUDIO_BRIDGE_PORT__;
    try { delete window.__STUDIO_BRIDGE_PORT__; } catch (_) { window.__STUDIO_BRIDGE_PORT__ = undefined; }
    port.onmessage = handleParentMessage;
    port.postMessage({
      type: "bridge-ready",
      protocolVersion: CFG.protocolVersion,
      origin: String(window.location.origin),
      mode: mode,
      theme: theme
    });
  } else {
    var channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = handleParentMessage;
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(
        { type: CFG.handshakeType, protocolVersion: CFG.protocolVersion },
        "*",
        [channel.port2]
      );
    }
    port.postMessage({
      type: "bridge-ready",
      protocolVersion: CFG.protocolVersion,
      origin: String(window.location.origin),
      mode: mode,
      theme: theme
    });
  }
})();`;
}
