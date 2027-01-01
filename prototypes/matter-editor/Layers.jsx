// The layers list, and the groups that tidy it. Nothing here changes the component or its code.
import { memo, useEffect as effect, useRef as ref, useState as state } from "react";
import {
  Check,
  ChevronRight,
  Component,
  Copy,
  Folder,
  Group,
  Image,
  LoaderCircle,
  PanelLeftClose,
  Square,
  Type,
  Ungroup,
  X,
} from "lucide-react";
import { activeOf } from "../../lib/editor/document";
import { layersOf, whyNotTogether } from "../../lib/editor/groups";
import { B, ic } from "./controls";
import { isUse } from "./parts.mjs";

const keyOf = (layer) => layer.kind + ":" + layer.id;
/** Only the quoted part of a name comes from editable words. Keep the
 * original source name for the code review and when an edit is undone. */
export function layerName(doc, id) {
  const { name, words } = doc.parts[id];
  const text = activeOf(doc).edits[id]?.text;
  const quote = name.indexOf("“");
  if (!words || text === undefined || quote < 0 || !name.endsWith("”")) return name;
  const value = text.trim().replace(/\s+/g, " ");
  const letters = Array.from(value);
  const label = letters.length > 28 ? letters.slice(0, 27).join("").trimEnd() + "…" : value;
  return name.slice(0, quote) + (label ? "“" + label + "”" : "Empty text");
}
/** Every part a row stands for. */
const partsIn = (layer) =>
  layer.kind === "part" ? [layer.id] : layer.layers.map((it) => it.id);

function rowsOf(layers, folded, level = 1, above = []) {
  return layers.flatMap((layer) => {
    const key = keyOf(layer);
    const row = { layer, key, level, above };
    return folded(key)
      ? [row]
      : [row, ...rowsOf(layer.layers, folded, level + 1, [...above, key])];
  });
}

function iconOf(layer, part) {
  if (layer.kind === "group") return Folder;
  if (layer.kind === "component" || isUse(layer.id)) return Component;
  if (["img", "picture", "svg", "video", "canvas"].includes(part.tag))
    return Image;
  return part.words || (!layer.layers.length && /^(?:p|span|h[1-6]|label|a|strong|em|small|time)$/.test(part.tag))
    ? Type
    : Square;
}

function Name({ value, label, focus, done }) {
  const input = ref(null);
  effect(() => {
    if (focus) input.current.select();
  }, [focus]);
  return (
    <input
      ref={input}
      className="layer-name"
      aria-label={label}
      defaultValue={value}
      maxLength={60}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => done(e.target.value.trim() || value)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") e.target.value = value;
        if (["Enter", "Escape"].includes(e.key)) e.target.blur();
      }}
    />
  );
}

/** The agent's ideas. Each can be renamed or made smaller before it is taken. */
function Suggestions({ doc, act, point }) {
  const all = Object.entries(doc.suggested);
  const ids = all.map(([id]) => id);
  return (
    <section className="ideas" aria-label="Suggested groups">
      <h3>
        {all.length === 1 ? "Suggested group" : all.length + " suggested groups"}
      </h3>
      <div className="ideas-list">
        {all.map(([id, group]) => (
          <div
            key={id}
            className="idea"
            role="group"
            aria-label={group.name}
            onPointerEnter={() => point(group.parts)}
            onPointerLeave={() => point([])}
          >
            <div className="idea-head">
              <Name
                key={group.name}
                value={group.name}
                label={"Name of " + group.name}
                done={(name) => name !== group.name && act.rename(id, name)}
              />
              <B i={X} size={15} label={"Dismiss " + group.name} onClick={() => act.dismiss([id])} />
              <B i={Check} size={15} className="on" label={"Accept " + group.name} onClick={() => act.accept([id])} />
            </div>
            <ul>
              {group.parts.map((part) => (
                <li key={part} onPointerEnter={() => point([part])} onPointerLeave={() => point(group.parts)}>
                  <span>{layerName(doc, part)}</span>
                  {group.parts.length > 2 && (
                    <B
                      i={X}
                      size={13}
                      label={"Leave out " + layerName(doc, part)}
                      onClick={() => act.leaveOut(id, part)}
                    />
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      {all.length > 1 && (
        <div className="ideas-foot">
          <B onClick={() => act.dismiss(ids)}>Dismiss all</B>
          <B className="ink" onClick={() => act.accept(ids)}>
            Accept all
          </B>
        </div>
      )}
    </section>
  );
}

/** Where the editor can't write in the chat itself, the person carries the words over. */
function Request({ text, close }) {
  const [copied, setCopied] = state(false);
  const words = ref(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      words.current.select();
    }
  };
  return (
    <section className="ideas layer-ask" aria-label="Ask your agent">
      <h3>Ask your agent</h3>
      <p>Paste this in your chat. The suggestions show up here.</p>
      <textarea ref={words} readOnly rows={4} value={text} aria-label="Request for your agent" />
      <div className="ideas-foot">
        <B onClick={close}>Close</B>
        <B className="ink" i={copied ? Check : Copy} onClick={copy}>
          {copied ? "Copied" : "Copy"}
        </B>
      </div>
    </section>
  );
}

/** A dial drag changes no words, so it needn't redraw the list. */
const sameWords = (before, after) => {
  const a = activeOf(before).edits, b = activeOf(after).edits;
  return a === b || [a, b].every((edits) => Object.keys(edits).every((id) => a[id]?.text === b[id]?.text));
};
const still = (a, b) =>
  ["parts", "groups", "suggested"].every((k) => a.doc[k] === b.doc[k]) &&
  sameWords(a.doc, b.doc) &&
  a.chosen.join("\n") === b.chosen.join("\n") &&
  ["learned", "held", "naming", "request", "waiting", "canAsk", "inside", "act", "point", "top"].every((k) => a[k] === b[k]);

/** `learned` changes when the document comes to hold more parts of the code. */
export const Layers = memo(function Layers({
  doc,
  chosen,
  held,
  naming,
  request,
  waiting,
  canAsk,
  inside,
  act,
  point,
  top,
}) {
  // Another component starts folded, also one that comes later. The rest starts open.
  const [turned, setTurned] = state(() => new Set());
  const folded = (key) => key.startsWith("component:") !== turned.has(key);
  const turn = (keys) => setTurned((was) => new Set([...[...was].filter((key) => !keys.includes(key)), ...keys.filter((key) => !was.has(key))]));
  const [at, setAt] = state(null);
  const list = ref(null);
  const tree = layersOf(doc);
  const rows = rowsOf(tree, folded);
  const selected = (row) =>
    row.layer.kind === "part" ? chosen.includes(row.layer.id) : row.layer.id === held;
  const current = rows.find((r) => r.key === at) ?? rows.find(selected) ?? rows[0];
  const main = held ? "group:" + held : chosen[0] ? "part:" + chosen[0] : null;
  const why = chosen.length > 1 ? whyNotTogether(doc, chosen) : undefined;

  // What is picked on the page is shown here too, however deep it sits.
  effect(() => {
    if (!main) return;
    const row = rowsOf(tree, () => false).find((r) => r.key === main);
    if (!row) return;
    setAt(main);
    if (row.above.some(folded)) turn(row.above.filter(folded));
  }, [main]);
  effect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [main, turned]);

  const toggle = (key, open = folded(key)) => open === folded(key) && turn([key]);
  const choose = (row, e) => {
    setAt(row.key);
    const { layer } = row;
    if (layer.kind === "component") return toggle(row.key);
    if (layer.kind === "group") return act.hold(layer.id);
    if (e.metaKey || e.ctrlKey)
      return act.choose(chosen.includes(layer.id) ? chosen.filter((id) => id !== layer.id) : [...chosen, layer.id]);
    if (e.shiftKey && chosen.length) {
      const ends = [chosen[0], layer.id].map((id) => rows.findIndex((r) => r.layer.id === id));
      const between = rows.slice(Math.min(...ends), Math.max(...ends) + 1);
      const near = between.filter((r) => r.layer.kind === "part" && r.level === row.level).map((r) => r.layer.id);
      return act.choose([chosen[0], ...near.filter((id) => id !== chosen[0])]);
    }
    act.choose([layer.id], e.detail === 0);
  };
  const keys = (e) => {
    const i = rows.indexOf(current);
    const go = (next) => {
      if (!next) return;
      setAt(next.key);
      list.current.querySelector(`[data-row="${CSS.escape(next.key)}"]`)?.focus();
    };
    const open = !folded(current.key) && current.layer.layers.length > 0;
    const move = {
      ArrowDown: () => go(rows[i + 1]),
      ArrowUp: () => go(rows[i - 1]),
      Home: () => go(rows[0]),
      End: () => go(rows.at(-1)),
      ArrowRight: () => (open ? go(rows[i + 1]) : toggle(current.key, true)),
      ArrowLeft: () => (open ? toggle(current.key, false) : go(rows.find((r) => r.key === current.above.at(-1)))),
      Enter: () => choose(current, e),
      " ": () => choose(current, e),
      F2: () => current.layer.kind === "group" && act.name(current.layer.id),
    }[e.key];
    if (!move) return;
    e.preventDefault();
    move();
  };

  return (
    <aside className="layers-panel" aria-label="Layers" style={{ top }}>
      <div className="layers-head">
        <h2>Layers</h2>
        <B i={PanelLeftClose} label="Hide layers (L)" onClick={act.close} />
      </div>
      {doc.suggested ? (
        <Suggestions doc={doc} act={act} point={point} />
      ) : request ? (
        <Request text={request} close={act.forget} />
      ) : null}
      <div
        ref={list}
        className="layers-tree"
        role="tree"
        aria-label="Layers"
        aria-multiselectable="true"
        onKeyDown={keys}
        onPointerLeave={() => point([])}
      >
        {rows.map((row) => {
          const { layer, key, level } = row;
          const part = doc.parts[layer.id];
          const name = layer.kind === "part" ? layerName(doc, layer.id) : layer.name;
          return (
            <div
              key={key}
              data-row={key}
              className={"layer-row " + layer.kind}
              role="treeitem"
              aria-level={level}
              aria-label={layer.kind === "group" ? name + ", group" : name}
              aria-selected={selected(row)}
              aria-expanded={layer.layers.length ? !folded(key) : undefined}
              tabIndex={row === current ? 0 : -1}
              style={{ "--level": Math.min(level, 9) - 1 }}
              onFocus={() => setAt(key)}
              onClick={(e) => choose(row, e)}
              onDoubleClick={() => layer.kind === "group" && act.name(layer.id)}
              onPointerEnter={() => point(layer.kind === "component" ? [] : partsIn(layer))}
            >
              <span
                className="layer-fold"
                aria-hidden="true"
                onClick={(e) => {
                  if (!layer.layers.length) return;
                  e.stopPropagation();
                  toggle(key);
                }}
              >
                {layer.layers.length > 0 && ic(ChevronRight, 13)}
              </span>
              {ic(iconOf(layer, part), 15)}
              {naming === layer.id ? (
                <Name value={name} label="Group name" focus done={(next) => (next === name ? act.name(null) : act.rename(layer.id, next))} />
              ) : (
                <span className="layer-label" title={name}>
                  {name}
                </span>
              )}
            </div>
          );
        })}
      </div>
      <div className="layers-foot">
        {held ? (
          <B className="full soft" i={Ungroup} onClick={() => act.ungroup(held)}>
            Ungroup
          </B>
        ) : chosen.length > 1 ? (
          <B className="full ink" i={Group} disabled={!!why} onClick={act.group}>
            Group {chosen.length} layers
          </B>
        ) : canAsk ? (
          <B className="full soft" i={waiting ? LoaderCircle : Group} disabled={waiting} onClick={act.ask}>
            {waiting ? "Asking your agent" : "Group this"}
          </B>
        ) : null}
        <p>
          {why ??
            (held || chosen.length > 1
              ? "Groups only tidy this list. Your code stays the same."
              : canAsk
                ? `Your agent suggests groups inside ${inside}. You decide.`
                : "Hold ⌘ or Ctrl and click layers to group them. Your code stays the same.")}
        </p>
      </div>
    </aside>
  );
}, still);
