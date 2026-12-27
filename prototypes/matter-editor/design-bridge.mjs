import { designStyleToCSS } from "@/lib/canvas/design-style-to-css";
import { serializeInlineStyle } from "@/lib/canvas/design-node-to-html";
import { variablesToCssVars } from "@/lib/canvas/design-variables";
import { motionToCss, transitionToCss } from "@/lib/canvas/design-motion";
import { readField, writeField, selector, sources } from "./repeats.mjs";

export const textNodes = {
  card: {
    id: "heading",
    title: "Screen title",
    text: "Send money",
    size: 28,
    weight: 610,
  },
  activity: {
    id: "recent-title",
    title: "Section title",
    text: "Recent transfers",
    size: 15,
    weight: 555,
  },
  person: {
    id: "to-label",
    title: "Recipient label",
    text: "To",
    size: 14,
    weight: 455,
  },
  amount: {
    id: "amount-label",
    title: "Amount label",
    text: "Amount",
    size: 14,
    weight: 455,
  },
  send: {
    id: "send-label",
    title: "Button label",
    text: "Send",
    size: 16,
    weight: 540,
  },
};
const labels = Object.values(textNodes);
const geometry = {
  card: { display: "grid", gridTemplate: "100%", gap: 14 },
  wallet: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    gap: 40,
    overflow: "hidden",
  },
  amount: {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  person: {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  activity: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: 4,
    borderColor: "#83839332",
    borderWidth: 1,
  },
  send: {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  "recent-row": {
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  "recent-avatar": { display: "grid", overflow: "hidden", aspectRatio: "1" },
};
const pad = (x, y = x) => ({ top: y, right: x, bottom: y, left: x });
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const keyFor = (part, repeat, text) =>
  text?.id ??
  (repeat ? repeat.src + (repeat.all ? "" : "/" + repeat.id) : part);
export function nodeFor(b, part, repeat, text, title) {
  const id = keyFor(part, repeat, text),
    s = b.style[part];
  const entry = b.deep?.[id];

  const row = repeat?.src === "recent-row";
  const base = text
    ? {
        width: "hug",
        height: "hug",
        fontSize: text.size,
        fontWeight: text.weight,
      }
    : repeat
      ? {
          ...geometry[repeat.src],
          width: row ? "fill" : readField(b, repeat, "size"),
          height: row ? readField(b, repeat, "size") : "hug",
          padding: pad(
            readField(b, repeat, "pad"),
            row ? 0 : readField(b, repeat, "pad"),
          ),
          borderRadius: readField(b, repeat, "radius"),
        }
      : {
          ...geometry[part],
          width: "fill",
          height: "hug",
          background: s.fill,
          borderRadius: s.radius,
          padding: pad(s.pad),
          fontSize: s.font,
          opacity: s.opacity / 100,
        };
  return {
    id,
    type: text ? "text" : "frame",
    name: title,
    style: {
      ...base,
      ...(repeat
        ? detailFor(b, repeat.src, repeat.all ? undefined : repeat.id)
        : entry?.style),
    },
    ...(text
      ? { content: { text: entry?.text ?? text.text } }
      : { children: [] }),
  };
}
export function clearDetail(b, part, repeat, text, fields) {
  const id = keyFor(part, repeat, text);
  for (const [key, entry] of Object.entries(b.deep || {})) {
    if (key !== id && !(repeat?.all && key.startsWith(id + "/"))) continue;
    if (fields) {
      for (const field of fields) delete entry.style[field];
      if (!Object.keys(entry.style).length && entry.text === undefined)
        delete b.deep[key];
    } else delete b.deep[key];
  }
  if (b.deep && !Object.keys(b.deep).length) delete b.deep;
}
export function editNode(b, part, repeat, text, before, after, variables) {
  const id = before.id;
  const keys = new Set([
    ...Object.keys(before.style),
    ...Object.keys(after.style),
  ]);
  if (variables && !eq(variables, b.variables)) b.variables = variables;
  for (const field of keys) {
    if (eq(before.style[field], after.style[field])) continue;
    // The full inspector represents the CSS defaults as absent values.
    // Replace sample defaults explicitly so e.g. zero radius is square.
    const value =
      after.style[field] ??
      { borderRadius: 0, opacity: 1, padding: pad(0), gap: 0 }[field];
    clearDetail(b, part, repeat, text, [field]);
    if (!text && !repeat) {
      const simple = {
        opacity: "opacity",
        background: "fill",
        borderRadius: "radius",
        fontSize: "font",
      }[field];
      if (
        simple &&
        (typeof value === "number" ||
          (field === "background" && /^#[a-f0-9]{6}$/i.test(value)))
      ) {
        const v = field === "opacity" ? Math.round(100 * value) : value;
        b.style[part][simple] = v;
        if (
          b.shared &&
          field === "borderRadius" &&
          ["amount", "person", "send"].includes(part)
        ) {
          b.token = v;
          for (const k of ["amount", "person", "send"]) b.style[k].radius = v;
        }
        continue;
      }
    }
    if (repeat) {
      const row = repeat.src === "recent-row";
      const prop =
        field === "borderRadius"
          ? "radius"
          : field === (row ? "height" : "width")
            ? "size"
            : null;
      const limit = sources[repeat.src].fields[prop];
      if (limit && typeof value === "number") {
        writeField(b, repeat, prop, value);
        continue;
      }
    }
    const original = nodeFor(b, part, repeat, text, before.name).style[field];
    if (eq(value, original)) continue;
    const overrides = ((b.deep ??= {})[id] ??= {
      style: {},
      name: before.name,
    });
    overrides.style[field] = value ?? null;
  }
  if (text && before.content.text !== after.content.text) {
    const target = ((b.deep ??= {})[id] ??= { style: {}, name: before.name });
    target.text = after.content.text;
    if (target.text === text.text) delete target.text;
    clearDetail(b, part, repeat, text, []);
  }
}
function targetSelector(id) {
  const [key, copy] = id.split("/");
  return sources[key] ? selector(key, copy) : '[data-node-id="' + id + '"]';
}
export const styleVars = (b) => variablesToCssVars(b.variables);
function cssFor(style, b) {
  const css = designStyleToCSS(style, { variableStore: b.variables });
  if (!style.position) delete css.position;
  if (style.padding === null)
    Object.assign(css, {
      paddingTop: 0,
      paddingBottom: 0,
      paddingLeft: 0,
      paddingRight: 0,
    });
  if (style.x != null) css.left = style.x;
  if (style.y != null) css.top = style.y;
  if (style.position === "fixed") css.position = "absolute";
  if (style.height != null) {
    css.flexGrow = 0;
    css.minHeight = style.minHeight ?? 0;
  }
  if (style.width != null && style.width !== "fill") css.alignSelf = "start";
  if (style.background === null) css.backgroundColor = "transparent";
  if (style.effects && style.effects.length === 0) css.boxShadow = "none";
  if (style.transition)
    css.transition = transitionToCss(style.transition).transitionCss;
  return css;
}
function detailFor(b, src, copy) {
  const base = b.deep?.[src]?.style,
    override = copy && b.deep?.[src + "/" + copy]?.style;
  const values = { ...base, ...override };
  const single = copy && b.repeats?.[src]?.[copy];
  if (!single) return values;
  if (single.size != null)
    delete values[src === "recent-row" ? "height" : "width"];
  if (single.radius != null) delete values.borderRadius;
  if (single.pad != null) delete values.padding;
  return values;
}
export function extraStyle(b, src, copy) {
  if (!b.deep) return {};
  return cssFor(detailFor(b, src, copy), b);
}
export function deepSheet(b, frame) {
  const scope =
    ".transfer-card" + (frame ? '[data-frame="' + frame + '"]' : "");
  const blocks = [];
  if (!frame && b.variables) {
    const vars = Object.entries(styleVars(b))
      .map(([k, v]) => k + ": " + v + ";")
      .join("\n  ");
    if (vars) blocks.push(scope + " {\n  " + vars + "\n}");
  }
  for (const [id, entry] of Object.entries(b.deep ?? {})) {
    const st = entry.style;
    const target = id === "card" ? scope : scope + " " + targetSelector(id);
    const put = (sel, props, important = false) => {
      const css = serializeInlineStyle(props);
      if (css)
        blocks.push(
          sel +
            " {\n  " +
            css.split("; ").join((important ? " !important" : "") + ";\n  ") +
            (important ? " !important" : "") +
            ";\n}",
        );
    };
    if (!frame) put(target, cssFor(st, b));
    for (const [state, values] of Object.entries(st.states || {})) {
      const mode = { hover: "Hover", active: "Pressed", focus: "Focus" }[state];
      const sel = frame
        ? '[data-mode="play"] ' +
          target +
          ":" +
          state +
          ", " +
          target +
          ".forced-" +
          mode
        : target + ":" + state;
      put(sel, cssFor(values, b), !!frame);
    }
    if (st.motion) {
      const motion = motionToCss(st.motion, id);
      blocks.push(motion.keyframesCss);
      put(target + (motion.trigger === "hover" ? ":hover" : ""), {
        animation: motion.animationCss,
      });
    }
    if (st.transition) {
      const hover = transitionToCss(st.transition).hoverDecls;
      if (hover.length)
        blocks.push(target + ":hover { " + hover.join("; ") + "; }");
    }
  }
  return blocks.join("\n\n");
}
export function deepChanges(b) {
  const result = [];
  for (const [id, entry] of Object.entries(b.deep ?? {})) {
    for (const [k, v] of Object.entries({
      ...entry.style,
      ...(entry.text != null ? { text: entry.text } : {}),
    })) {
      const label = k
        .replace(/([A-Z])/g, " $1")
        .replace(/^./, (x) => x.toUpperCase())
        .toLowerCase();
      const desc =
        typeof v === "object"
          ? k === "padding"
            ? Object.values(v ?? {})
                .map((n) => n + "px")
                .join(" ")
            : "Edited"
          : String(v);
      result.push({
        part: entry.name,
        key: k,
        target: id,
        label,
        after: desc,
        deep: true,
      });
    }
  }
  return result;
}
export function copyChanges(b) {
  return labels
    .filter((t) => b.deep?.[t.id]?.text != null)
    .map((t) => ({ label: t.title, before: t.text, after: b.deep[t.id].text }));
}
