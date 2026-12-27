import { FullInspector } from "./FullInspector.jsx";
import {
  nodeFor,
  editNode,
  deepChanges,
  deepSheet,
  textNodes,
  extraStyle,
  styleVars,
  copyChanges,
  clearDetail,
} from "./design-bridge.mjs";
import { useRailResize } from "../../app/canvas-v1/hooks/useRailResize";
import { Type as TypeIcon } from "lucide-react";
import React, {
  useState as state,
  useRef as ref,
  useEffect as effect,
  useLayoutEffect as layout,
} from "react";
import { RepeatHandles } from "./RepeatHandles";
import {
  transfers,
  sources,
  selector,
  readField,
  writeField,
  repeatCSS,
  repeatChanges,
} from "./repeats.mjs";
import { createRoot } from "react-dom/client";
import {
  GripVertical,
  ArrowUp,
  ArrowDown,
  LockKeyhole,
  Monitor,
  Smartphone,
  ArrowDownUp,
  Rows2,
  CheckCircle2,
  TriangleAlert,
  LayoutList,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  Sun,
  Moon,
  Copy,
  Undo2,
  Redo2,
  Play,
  MousePointer2,
  Check,
  Plus,
  Minus,
  Camera,
  Focus,
  Columns2,
  Component,
  History,
  Layers,
  Settings2,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Code2,
  X,
  GitPullRequest,
  ArrowUpRight,
  ArrowRight,
  ArrowLeft,
  Nfc as Contactless,
  TextCursorInput,
  Wallet,
  CircleHelp,
  MessageSquarePlus,
  Trash2,
  Link2,
  Download,
  UserRound,
  MousePointerClick,
  Square,
  SquareSplitHorizontal,
} from "lucide-react";
const parts = {
  card: "Transfer screen",
  activity: "Recent transfers",
  wallet: "Balance card",
  amount: "Amount field",
  person: "Recipient",
  send: "Send button",
};
const icons = {
  card: Component,
  activity: History,
  wallet: Wallet,
  amount: TextCursorInput,
  person: UserRound,
  send: MousePointerClick,
};
const tones = ["#F3F4F6", "#E3EBFF", "#E2F3EA", "#FFF0D9", "#F1E7FF"];
const inks = ["#19191E", "#4455DD", "#126456", "#8B4F28", "#6646AD"];
const art = ["#364EE1", "#116B91", "#147465", "#BE5945", "#793DAD"];
const darktones = ["#292A31", "#243259", "#203931", "#413325", "#3B2D4D"];
const config = (radius, pad, font, fill, depth = 4, bounce = 32) => ({
  radius,
  pad,
  font,
  fill,
  depth,
  bounce,
  opacity: 100,
  shadow: 0,
});
const base = {
  card: { ...config(24, 28, 22, "#FFFFFF"), shadow: 24 },
  activity: config(16, 16, 15, "#FFFFFF"),
  wallet: config(17, 19, 26, art[0]),
  amount: config(16, 18, 34, tones[0]),
  person: config(16, 16, 16, tones[0]),
  send: config(16, 17, 16, inks[0], 6, 45),
};
const ranges = {
  activity: [
    [0, 40],
    [8, 24],
    [13, 21],
  ],
  card: [
    [0, 48],
    [12, 36],
    [16, 34],
  ],
  amount: [
    [0, 48],
    [10, 32],
    [22, 52],
  ],
  wallet: [
    [0, 48],
    [10, 32],
    [18, 40],
  ],
  person: [
    [0, 44],
    [8, 23],
    [12, 21],
  ],
  send: [
    [0, 36],
    [10, 27],
    [12, 23],
  ],
};
const labels = {
  gap: "Gap",
  order: "Reading order",
  columns: "Wide layout",
  radius: "Radius",
  pad: "Padding",
  font: "Type size",
  fill: "Fill",
  depth: "Press depth",
  bounce: "Bounce",
  opacity: "Opacity",
  shadow: "Shadow",
};
const prop = {
  radius: "border-radius",
  pad: "padding",
  font: "font-size",
  fill: "background-color",
  depth: "--press-depth",
  bounce: "--spring-return",
  opacity: "opacity",
  shadow: "--shadow",
};
const unit = (k) =>
  ["fill", "order", "columns"].includes(k)
    ? ""
    : ["depth", "bounce", "opacity", "shadow"].includes(k)
      ? "%"
      : "px";
const contacts = [
  ["Maya Chen", "@maya", "MC", "#FFD3BF"],
  ["Luis Rivera", "@luis", "LR", "#C6DFF7"],
  ["Ivy Stone", "@ivy", "IS", "#C5E5CC"],
];
const usd = { USD: ["$", 1], EUR: ["€", 0.92], GBP: ["£", 0.78] };
const uid = () => Math.random().toString(36).slice(2, 11),
  clone = (o) => JSON.parse(JSON.stringify(o));
const initialOrder = ["wallet", "activity", "amount", "person"];
const initialLayout = { order: initialOrder, gap: 16, columns: 2 };
const nodesFor = (b) => [...b.layout.order, "send"];
const movable = (k) => initialOrder.includes(k);
const brief = new URLSearchParams(location.search);
const startingTab = !brief.get("intent")
  ? "Design"
  : { design: "Design", style: "Design", motion: "Motion", layout: "Layout" }[
      ["style", "motion", "layout", "design"].find(
        (key) => key === brief.get("intent"),
      ) || "layout"
    ];
const startingPart = Object.keys(parts).includes(brief.get("focus"))
  ? brief.get("focus")
  : startingTab === "Motion"
    ? "send"
    : brief.get("intent") === "style"
      ? "amount"
      : "person";
const equalOrder = (a, b) => a.join(",") === b.join(",");
function moved(order, k, index) {
  const rest = order.filter((x) => x !== k);
  rest.splice(index, 0, k);
  return rest;
}
const make = () => ({
  layout: clone(initialLayout),
  id: uid(),
  style: clone(base),
  shared: false,
  token: 16,
  pins: [],
  form: { text: "250.00", who: 0, cur: "USD", paid: false, account: 0 },
});
const money = (n, cur) =>
  usd[cur][0] +
  Number(n || 0).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const units = (v, k) => String(v) + unit(k);
const tokenParts = ["amount", "person", "send"];
function singleChanges(b) {
  const result = [];
  if (!equalOrder(b.layout.order, initialOrder))
    result.push({
      part: "Screen",
      target: "screen",
      key: "order",
      before: initialOrder,
      after: b.layout.order,
    });
  if (b.layout.columns !== 2)
    result.push({
      part: "Screen",
      target: "screen",
      key: "columns",
      before: "Columns",
      after: "Stack",
    });
  if (b.layout.gap !== 16)
    result.push({
      part: "Screen",
      target: "screen",
      key: "gap",
      attr: "--block-gap",
      before: 16,
      after: b.layout.gap,
    });
  if (b.token !== 16)
    result.push({
      part: "Shared token",
      target: "root",
      key: "radius",
      before: 16,
      after: b.token,
      attr: "--radius-control",
    });
  for (const p of Object.keys(parts))
    for (const k of Object.keys(base[p])) {
      const before = base[p][k],
        after = b.style[p][k],
        bound = tokenParts.includes(p) && k === "radius";
      if ((bound ? b.token : before) === after) continue;
      result.push({
        part: parts[p],
        target: p,
        key: k,
        before: bound ? b.token : before,
        after,
        attr: prop[k],
      });
    }
  return result;
}
function changes(b) {
  return [...singleChanges(b), ...repeatChanges(b), ...deepChanges(b)];
}
function cssText(b) {
  return [singleCSS(b), repeatCSS(b), deepSheet(b)]
    .filter(Boolean)
    .join("\n\n");
}
function singleCSS(b) {
  const data = singleChanges(b).filter(
    (x) => x.key !== "order" && x.key !== "columns",
  );
  return [...new Set(data.map((d) => d.target))]
    .map((t) => {
      const selector =
        t === "root"
          ? ":root"
          : t === "card" || t === "screen"
            ? ".transfer-card"
            : ".transfer-card ." +
              ({ person: "recipient", wallet: "balance" }[t] || t);
      return (
        selector +
        " {\n" +
        data
          .filter((x) => x.target === t)
          .map(
            (d) =>
              "  " +
              d.attr +
              ": " +
              (d.key === "opacity" ? d.after / 100 : units(d.after, d.key)) +
              ";",
          )
          .join("\n") +
        "\n}"
      );
    })
    .join("\n\n");
}
function layoutChanged(b) {
  return !equalOrder(b.layout.order, initialOrder) || b.layout.columns !== 2;
}
function sourceText(b) {
  const copy = copyChanges(b);
  if (copy.length)
    return ["// Text changes", JSON.stringify(copy, null, 2), baseSourceText(b)]
      .filter(Boolean)
      .join("\n");
  return baseSourceText(b);
}
function baseSourceText(b) {
  if (!layoutChanged(b)) return cssText(b);
  return (
    "// TransferLayout.js · blocks render in this order\nexport const layout = " +
    JSON.stringify(b.layout, null, 2) +
    ";\n// Send follows the editable blocks.\n" +
    (cssText(b) ? "\n/* Transfer styles */\n" + cssText(b) : "")
  );
}
function download(name, data) {
  const u = URL.createObjectURL(new Blob([data], { type: "text/plain" })),
    a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), 4000);
}
const ic = (Icon, n = 17) => (
  <Icon size={n} strokeWidth={1.8} aria-hidden="true" />
);
function B({ i: I, children, label, className = "", size = 17, ...rest }) {
  return (
    <button
      type="button"
      className={"b " + className + (!children ? " icon" : "")}
      title={label}
      aria-label={label}
      {...rest}
    >
      {I && ic(I, size)}
      {children}
    </button>
  );
}
function waveArt() {
  const c = document.createElement("canvas"),
    s = 3;
  c.width = 380 * s;
  c.height = 152 * s;
  const g = c.getContext("2d");
  g.scale(s, s);
  // A folded ribbon drawn from fine lines over a grainy cobalt ground.
  const bg = g.createLinearGradient(0, 0, 350, 152);
  bg.addColorStop(0, "#2f4baf");
  bg.addColorStop(0.31, "#334dd2");
  bg.addColorStop(0.7, "#192e8a");
  bg.addColorStop(1, "#0b1754");
  g.fillStyle = bg;
  g.fillRect(0, 0, 380, 152);
  for (const [x, y, r, k] of [
    [145, 132, 170, "#12216c"],
    [336, 0, 172, "#587bff"],
    [235, 109, 91, "#4557fb"],
    [380, 130, 128, "#112885"],
  ]) {
    const bg = g.createRadialGradient(x, y, 0, x, y, r);
    bg.addColorStop(0, k);
    bg.addColorStop(1, k + "00");
    g.fillStyle = bg;
    g.fillRect(0, 0, 380, 152);
  }
  const band = (n, fn, fade) => {
    for (let j = 0; j < n; j++) {
      let t = j / n;
      g.beginPath();
      fn(t);
      g.lineWidth = 0.48 + Math.sin(t * 3) * 0.2;
      const grad = g.createLinearGradient(85, 0, 380, 70);
      for (const [pos, alpha] of [
        [0, 0],
        [0.18, 0.15],
        [0.4, 0.48],
        [0.66, 0.92],
        [0.91, 1],
        [1, 0.54],
      ])
        grad.addColorStop(pos, "rgba(188,226,255," + alpha * fade(t) + ")");
      g.strokeStyle = grad;
      g.stroke();
    }
  };
  band(
    78,
    (t) => {
      g.moveTo(61, 74 + 130 * t);
      g.bezierCurveTo(
        188,
        180 - t * 132,
        237,
        -130 + t * 220,
        406,
        116 - t * 87,
      );
    },
    (t) => 0.48 - 0.2 * t,
  );
  band(
    110,
    (t) => {
      g.moveTo(35, 108 + 124 * t);
      g.bezierCurveTo(
        221,
        199 - t * 183,
        253,
        -45 + 219 * t,
        393,
        40 + t * 108,
      );
    },
    (t) => 0.7 - 0.37 * t,
  );
  band(
    69,
    (t) => {
      g.moveTo(153, 187 - t * 60);
      g.bezierCurveTo(
        298,
        159 + t * 28,
        317,
        -26 + t * 116,
        401,
        -22 + 130 * t,
      );
    },
    (t) => 0.65 - 0.38 * t,
  );
  const d = g.getImageData(0, 0, c.width, c.height);
  let seed = 11;
  for (let j = 0; j < d.data.length; j += 4) {
    seed = (seed * 16807) % 2147483647;
    const q = (seed / 2147483647 - 0.5) * 16;
    for (let k = 0; k < 3; k++) d.data[j + k] += q;
  }
  g.putImageData(d, 0, 0);
  return c.toDataURL("image/jpeg", 0.97);
}
const ribbon = waveArt();
function graphic(fill) {
  const index = art.indexOf(fill);
  return {
    backgroundImage: "url(" + ribbon + ")",
    filter:
      index === 0
        ? ""
        : index > 0
          ? "hue-rotate(" + [0, -34, -74, 140, 43][index] + "deg)"
          : "grayscale(1)",
    mixBlendMode: index < 0 ? "luminosity" : "normal",
  };
}
function styleFor(s, k, dark) {
  let fill = s.fill,
    fg;
  if (dark && ["card", "amount", "person", "activity"].includes(k)) {
    if (fill === "#FFFFFF") fill = "#1c1d22";
    if (tones.includes(fill)) fill = darktones[tones.indexOf(fill)];
  }
  if (dark && k === "send" && fill === inks[0]) fill = "#f4f4f7";
  const rgb = [1, 3, 5]
    .map((i) => parseInt(fill.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  fg =
    0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.32
      ? "#19191e"
      : "#ffffff";
  return {
    borderRadius: s.radius,
    paddingLeft: s.pad,
    paddingRight: s.pad,
    paddingTop: s.pad,
    paddingBottom: s.pad,
    fontSize: s.font,
    backgroundColor: fill,
    color: k === "wallet" ? "white" : fg,
    opacity: s.opacity / 100,
    boxShadow: s.shadow
      ? "0 1px 3px #1819250b,0 " +
        s.shadow * 0.42 +
        "px " +
        s.shadow * 1.35 +
        "px -5px rgba(21,24,46," +
        (0.055 + s.shadow / 490) +
        ")"
      : "none",
  };
}
function Photo({ who, square = false }) {
  const c = contacts[who];
  return (
    <svg viewBox="0 0 42 42" className="portrait" role="img" aria-label={c[0]}>
      <rect fill={c[3]} width="42" height="42" rx={square ? 0 : 21} />
      <g transform={"rotate(" + (who * 40 + 12) + " 21 21)"}>
        {Array.from({ length: 9 }, (_, i) => (
          <ellipse
            key={i}
            cx="21"
            cy="12.5"
            rx="3.9"
            ry="9.5"
            fill={["#FA6533", "#2E5AC1", "#257254"][who]}
            transform={"rotate(" + i * 40 + " 21 21)"}
          />
        ))}
      </g>
      <circle cx="21" cy="21" r="5.2" fill="#372326" />
    </svg>
  );
}
function Card({
  board,
  original = false,
  dark = false,
  mode = "sample",
  part,
  select,
  openForm,
  setForm,
  onPin,
  viewNote,
  forced = "Default",
  animate,
  width = 816,
  repeat,
  textLayer,
}) {
  const frame = React.useId();
  const sheet = original
    ? ""
    : [repeatCSS(board, frame), deepSheet(board, frame)].join("\n").trim();
  const extra = (key, copy) => (original ? {} : extraStyle(board, key, copy));
  function label(key, tag, cl) {
    const Tag = tag,
      t = textNodes[key];
    return (
      <Tag
        data-node-id={t.id}
        data-typography={key}
        className={
          (cl || "") +
          (textLayer?.id === t.id && !original ? " forced-" + forced : "")
        }
        style={extra(t.id)}
        onDoubleClick={(e) => {
          if (edit) {
            e.stopPropagation();
            select(key, null, t);
          }
        }}
      >
        {original ? t.text : (board.deep?.[t.id]?.text ?? t.text)}
      </Tag>
    );
  }
  function binding(src, id) {
    const twin =
      edit &&
      !original &&
      repeat?.all &&
      repeat.src === src &&
      repeat.id !== id;
    return {
      className:
        (src === "recent-row" ? "recent" : "recent-avatar") +
        (repeat?.src === src && (repeat.all || repeat.id === id) && !original
          ? " forced-" + forced
          : ""),
      "data-src": src,
      "data-copy": id,
      "data-twin": twin || undefined,
      "data-node-id":
        repeat?.src === src && repeat.id === id && !repeat.all
          ? src + "/" + id
          : src,
      style: extra(src, id),
    };
  }
  const structure = original ? initialLayout : board.layout;
  const model = original ? base : board.style,
    form = board.form;
  const edit = mode === "edit",
    interactive = mode === "play",
    pin = mode === "pin";
  const fill = (k) => styleFor(model[k], k, dark),
    cur = form.cur,
    person = contacts[form.who],
    amt = Number(form.text) || 0;
  const bal = (form.account === 0 ? 8420 : 2480) * usd[cur][1],
    ok = amt > 0 && amt <= bal;
  const props = (k, cl) => ({
    "data-k": k,
    "data-node-id": k,
    style: { ...fill(k), ...extra(k) },
    className:
      "part " +
      cl +
      (edit && !repeat && part === k ? " chosen" : "") +
      (!repeat && !textLayer && !original && part === k
        ? " forced-" + forced
        : ""),
    onClick: (e) => {
      e.stopPropagation();
      if (pin) onPin(e, k);
      else if (edit) {
        const node = e.target.closest("[data-src]");
        select(
          k,
          node
            ? {
                src: node.dataset.src,
                id: node.dataset.copy,
                all: repeat?.src === node.dataset.src ? repeat.all : true,
              }
            : null,
        );
      } else if (
        interactive &&
        k !== "card" &&
        !(k === part && forced === "Disabled")
      ) {
        if (k === "amount") {
          if (e.target.closest(".currency")) openForm("currency");
          else e.currentTarget.querySelector("input").focus();
        } else if (k === "activity") {
          const recent = e.target.closest("[data-recent]");
          if (recent)
            setForm({
              who: +recent.dataset.recent,
              text: recent.dataset.value,
            });
        } else {
          animate(k, e.currentTarget);
          openForm(k);
        }
      }
    },
    ...(k !== "card" && k !== "amount" && k !== "activity"
      ? {
          role: "button",
          tabIndex:
            interactive && !(part === k && forced === "Disabled") ? 0 : -1,
          onKeyDown: (e) => {
            if (interactive && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              e.currentTarget.click();
            }
          },
        }
      : {}),
  });
  const blocks = {
    wallet: (
      <div {...props("wallet", "balance")}>
        <div className="ribbon" style={graphic(model.wallet.fill)} />
        <div className="banktop">
          <span>
            <svg width="23" height="17" viewBox="0 0 23 17" fill="currentColor">
              <path d="M0 16 6.6 1H12L5.5 16zm8.3 0L14.9 1h5.5l-6.6 15zm8.1 0 3.2-7.6L23 16z" />
            </svg>{" "}
            {form.account ? "Savings" : "Personal"}
          </span>
          <Contactless size={23} strokeWidth={1.6} />
        </div>
        <div className="bankbottom">
          <b>{money(bal, cur)}</b>
          <span>•••• {form.account ? "9416" : "4829"}</span>
        </div>
      </div>
    ),
    amount: (
      <div {...props("amount", "amount")}>
        <div>
          {label("amount", "label")}
          <div className="figure">
            <span>{usd[cur][0]}</span>
            <input
              aria-label="Transfer amount"
              readOnly={!interactive}
              disabled={
                interactive && forced === "Disabled" && part === "amount"
              }
              tabIndex={interactive ? 0 : -1}
              inputMode="decimal"
              value={form.text}
              onChange={(e) => {
                let v = e.target.value.replace(",", ".");
                if (/^\d{0,5}(\.\d{0,2})?$/.test(v)) setForm({ text: v });
              }}
              onFocus={(e) => e.target.select()}
              onBlur={(e) => {
                if (e.target.value !== "")
                  setForm({ text: (Number(e.target.value) || 0).toFixed(2) });
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.target.blur();
              }}
              style={{
                fontSize:
                  form.text.length > 7
                    ? ".72em"
                    : form.text.length > 6
                      ? ".85em"
                      : "1em",
              }}
            />
          </div>
        </div>
        <button
          tabIndex={interactive ? 0 : -1}
          className="currency"
          disabled={interactive && forced === "Disabled" && part === "amount"}
        >
          {cur}
          {ic(ChevronDown, 15)}
        </button>
      </div>
    ),
    person: (
      <div {...props("person", "recipient")}>
        <Photo who={form.who} />
        <div>
          {label("person", "label")}
          <strong>{person[0]}</strong>
        </div>
        {ic(ChevronDown, 18)}
      </div>
    ),
    send: (
      <div
        {...props("send", "send")}
        aria-label="Send money"
        aria-disabled={!ok || (part === "send" && forced === "Disabled")}
      >
        {form.paid ? (
          <>{ic(Check, 18)} Sent in demo</>
        ) : !ok ? (
          "Check amount"
        ) : (
          <>
            <span>
              {label("send", "span")} {money(amt, cur)}
            </span>{" "}
            {ic(ArrowUpRight, 20)}
          </>
        )}
      </div>
    ),
    activity: (
      <div {...props("activity", "activity")}>
        {label("activity", "strong")}
        {transfers.map(({ id, who, amount }) => (
          <button
            type="button"
            key={id}
            {...binding("recent-row", id)}
            data-recent={who}
            data-value={amount}
            tabIndex={interactive || edit ? 0 : -1}
            disabled={
              interactive && forced === "Disabled" && part === "activity"
            }
            aria-label={"Repeat transfer to " + contacts[who][0]}
          >
            <span {...binding("recent-avatar", id)}>
              <Photo who={who} square />
            </span>
            <span>{contacts[who][0]}</span>
            <b>{money(amount, cur)}</b>
          </button>
        ))}
      </div>
    ),
  };
  const flow = (key) =>
    React.cloneElement(
      blocks[key],
      { key },
      blocks[key].props.children,
      mode !== "sample" &&
        board.pins.map((note, i) =>
          note.part === key ? pinButton(note, i) : null,
        ),
    );
  function pinButton(note, i) {
    return (
      <button
        onClick={(e) => {
          e.stopPropagation();
          viewNote(i);
        }}
        key={i}
        className="pin"
        title={note.text}
        style={{ left: note.x + "%", top: note.y + "%" }}
      >
        {i + 1}
      </button>
    );
  }
  const screen = props(
    "card",
    "transfer transfer-card" +
      (width >= 708 && structure.columns === 2 ? " split" : " stacked") +
      (width < 500 ? " compact" : ""),
  );
  return (
    <div
      {...screen}
      data-frame={frame}
      data-id={board.id}
      style={{
        ...(!original ? styleVars(board) : {}),
        ...screen.style,
        width: screen.style.width || width,
        "--block-gap": structure.gap + "px",
      }}
    >
      {sheet && <style>{sheet}</style>}
      <div className="appbar">
        <span className="wordmark">
          <svg width="26" height="19" viewBox="0 0 23 17" fill="currentColor">
            <path d="M0 16 6.6 1H12L5.5 16zm8.3 0L14.9 1h5.5l-6.6 15zm8.1 0 3.2-7.6L23 16z" />
          </svg>
          Matter
        </span>
        <span className="account-name">
          Alex Kim<span>AK</span>
        </span>
      </div>
      {label("card", "div", "headline")}
      <div className="flow">
        <div className="stack">{structure.order.slice(0, 2).map(flow)}</div>
        <div className="stack">
          {[...structure.order.slice(2), "send"].map(flow)}
        </div>
      </div>
      {mode !== "sample" &&
        board.pins.map((note, i) =>
          note.part === "card" ? pinButton(note, i) : null,
        )}
    </div>
  );
}

function Slider({ id, label, min, max, value, change, finish }) {
  const [typing, setTyping] = state(null);
  const commit = (str) => {
    if (str !== "" && Number.isFinite(+str)) {
      change(clamp(Math.round(+str), min, max));
      finish();
    }
    setTyping(null);
  };
  return (
    <div className="slider">
      <label htmlFor={"s-" + id}>{label || labels[id]}</label>
      <input
        id={"s-" + id}
        type="range"
        min={min}
        max={max}
        value={value}
        onChange={(e) => change(+e.target.value)}
        onPointerUp={finish}
        onPointerCancel={finish}
        onKeyUp={finish}
        onBlur={finish}
        style={{ "--progress": ((value - min) / (max - min)) * 100 + "%" }}
      />
      <div className="value">
        <input
          aria-label={(label || labels[id]) + " value"}
          inputMode="numeric"
          value={typing ?? value}
          onFocus={(e) => {
            setTyping(String(value));
            e.target.select();
          }}
          onBlur={(e) => commit(e.target.value)}
          onChange={(e) => setTyping(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.target.blur();
            if (e.key === "Escape") {
              e.target.value = value;
              e.target.blur();
            }
          }}
        />
        <span>{unit(id)}</span>
      </div>
    </div>
  );
}
function Curve({ s, change, finish, test }) {
  const k = s.bounce / 100;
  let pts = [];
  for (let i = 0; i < 101; i++)
    pts.push([
      11 + 2.42 * i,
      27 +
        58 *
          Math.exp(-i * 0.066) *
          (Math.cos(i * (0.08 + k * 0.18)) +
            0.4 * Math.sin(i * (0.08 + k * 0.18))),
    ]);
  const peak = pts.findIndex(
    (p, i) => i > 0 && i < 100 && p[1] <= pts[i - 1][1] && p[1] < pts[i + 1][1],
  );
  const start = ref(null);
  const move = (e) => {
    if (start.current)
      change(
        "bounce",
        clamp(
          Math.round(start.current.v + (start.current.x - e.clientX) / 1.25),
          0,
          100,
        ),
      );
  };
  return (
    <div className="curve" title="Drag horizontally to change bounce">
      <svg
        viewBox="0 0 264 100"
        onPointerDown={(e) => {
          start.current = { x: e.clientX, v: s.bounce };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e);
        }}
        onPointerUp={() => {
          start.current = null;
          finish();
          test();
        }}
        onPointerCancel={finish}
      >
        <path d="M10 27H253" stroke="var(--line)" strokeDasharray="4 3" />
        <polyline
          points={pts.map((p) => p.join(",")).join(" ")}
          stroke="var(--accent)"
          strokeWidth="2"
          fill="none"
        />
        <circle
          cx={pts[peak][0]}
          cy={pts[peak][1]}
          r="4.3"
          fill="var(--paper)"
          stroke="var(--accent)"
          strokeWidth="2"
        />
      </svg>
      <B i={Play} label="Test motion" onClick={test} />
    </div>
  );
}
const start = () => ({ boards: [make()], index: 0, captures: [], kept: null });
const storage = "studio-matter-full-v1";
function load() {
  try {
    const x = JSON.parse(localStorage.getItem(storage));
    if (x?.boards?.length) return x;
  } catch {}
  return start();
}
function Mini({ b, dark, orig = false, live, width = 816 }) {
  const box = ref();
  layout(() => {
    const el = box.current,
      c = el.firstChild;
    function sync() {
      let z = el.clientWidth / width;
      el.style.setProperty("--mini-scale", z);
      el.style.height = c.offsetHeight * z + "px";
    }
    const obs = new ResizeObserver(sync);
    obs.observe(el);
    obs.observe(c);
    sync();
    return () => obs.disconnect();
  }, [width]);
  return (
    <div ref={box} className={"mini" + (live ? " liveMini" : "")} inert={!live}>
      <Card board={b} original={orig} dark={dark} width={width} {...live} />
    </div>
  );
}
function press(el, { depth, bounce }) {
  if (el._pressFrame) cancelAnimationFrame(el._pressFrame);
  el.style.removeProperty("scale");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const start = performance.now();
  const draw = (t) => {
    const phase = Math.max(0, (t - start) / 640);
    if (phase >= 1 || !el.isConnected) {
      el.style.removeProperty("scale");
      el._pressFrame = null;
      return;
    }
    const i = (100 * (phase - 0.17)) / 0.83;
    const angle = i * (0.08 + 0.0018 * bounce);
    const y =
      phase <= 0.17
        ? phase / 0.17
        : Math.exp(-i * 0.066) * (Math.cos(angle) + 0.4 * Math.sin(angle));
    el.style.scale = String(1 - (depth / 100) * y);
    el._pressFrame = requestAnimationFrame(draw);
  };
  el._pressFrame = requestAnimationFrame(draw);
}
function App() {
  const rail = useRailResize({
    side: "right",
    storageKey: "matter-inspector-width",
    defaultWidth: 320,
    minWidth: 272,
    maxWidth: 392,
  });
  const [textLayer, setTextLayer] = state(null);

  const [doc, save] = state(load),
    current = ref(doc),
    [mode, setMode] = state("edit"),
    [part, pick] = state(startingPart),
    [repeat, link] = state(null),
    [tab, setTab] = state(startingTab),
    [forced, force] = state("Default");
  const [dark, theme] = state(false),
    [folded, fold] = state(false),
    [zoom, scale] = state(1),
    [orig, hold] = state(false),
    [popup, pop] = state(null),
    [notice, announce] = state(""),
    [modal, show] = state(""),
    [advanced, more] = state(false);
  const [device, setDevice] = state(
    brief.get("view") === "phone"
      ? 390
      : brief.get("view") === "desktop"
        ? 816
        : null,
  );
  const [moving, setMoving] = state(null),
    mover = ref(null),
    measures = ref();
  const [problems, report] = state([]);
  const [geometry, setGeo] = state(null),
    stage = ref(),
    panel = ref(),
    drag = ref(null),
    past = ref([]),
    future = ref([]),
    first = ref(null),
    timer = ref(null);
  const [text, write] = state(""),
    [anchor, place] = state(),
    [why, reason] = state(""),
    [showcode, code] = state(false),
    [approved, approve] = state(false),
    [sliding, slide] = state(false);
  const [testOriginal, setTestOriginal] = state(null),
    [testId, test] = state(null);
  const [win, resize] = state(() => [innerWidth, innerHeight]),
    [offset, shift] = state([0, 0]),
    [unsaved, temp] = state(false);
  const [W, H] = win,
    mobile = W < 820,
    pageWidth = device || (mobile ? 390 : 816),
    edit = mode === "edit",
    active = doc.index,
    b = doc.boards[active],
    visual = moving?.inside
      ? { ...b, layout: { ...b.layout, order: moving.order } }
      : b,
    s = b.style[part],
    length = doc.boards.length,
    compare = mode === "compare",
    panelOn = edit && !folded,
    heading =
      textLayer?.title ?? (repeat ? sources[repeat.src].name : parts[part]),
    Icon = textLayer ? TypeIcon : icons[part],
    delta = changes(b);
  const bg =
    part === "wallet"
      ? art
      : part === "send"
        ? inks
        : part === "card" || part === "activity"
          ? ["#FFFFFF", ...tones.slice(1)]
          : tones;
  const hasdraft =
    doc.kept &&
    doc.kept.id === b.id &&
    JSON.stringify(doc.kept.style) === JSON.stringify(b.style) &&
    b.token === doc.kept.token &&
    repeatCSS(b) === repeatCSS(doc.kept) &&
    JSON.stringify(b.deep) === JSON.stringify(doc.kept.deep) &&
    JSON.stringify(b.variables) === JSON.stringify(doc.kept.variables) &&
    JSON.stringify(b.layout) === JSON.stringify(doc.kept.layout);
  const note = (v) => {
    announce(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => announce(""), 2600);
  };
  const get = () => stage.current?.querySelector(".transfer");
  effect(() => {
    const replay = (event) => {
      if (
        event.detail?.itemId !== "matter" ||
        matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return;
      for (const node of stage.current?.querySelectorAll("[data-node-id]") ||
        []) {
        if (event.detail.nodeId && node.dataset.nodeId !== event.detail.nodeId)
          continue;
        if (getComputedStyle(node).animationName === "none") continue;
        const previous = node.style.animation;
        node.style.animation = "none";
        void node.offsetWidth;
        node.style.animation = previous;
      }
    };
    window.addEventListener("studio-os:replay-motion", replay);
    return () => window.removeEventListener("studio-os:replay-motion", replay);
  }, []);

  const push = (d) => {
    past.current.push(d);
    if (past.current.length > 80) past.current.shift();
    future.current = [];
  };
  const apply = (d, action = "add") => {
    const before = current.current;
    if (action === "drag") {
      if (!first.current) first.current = before;
    } else if (action === "add") push(before);
    current.current = d;
    save(d);
  };
  const finish = () => {
    if (first.current) {
      if (JSON.stringify(first.current) !== JSON.stringify(current.current))
        push(first.current);
      first.current = null;
      save({ ...current.current });
    }
    slide(false);
  };
  const patch = (fn, type = "add", d = current.current) => {
    const boards = d.boards.slice(),
      copy = clone(boards[d.index]);
    fn(copy);
    boards[d.index] = copy;
    apply({ ...d, boards }, type);
  };
  const cancelDrag = () => {
    if (first.current) apply(first.current, "quiet");
    first.current = null;
  };
  const changeRepeat = (key, value, step = false) => {
    // Rebuild each frame from the pointer-down snapshot. Dragging back to
    // the initial value must restore any individual exceptions too.
    const start = first.current ?? current.current;
    if (readField(start.boards[start.index], repeat, key) === value) {
      if (first.current) apply(start, "quiet");
      return;
    }
    patch(
      (a) => {
        clearDetail(a, part, repeat, null, [
          key === "pad"
            ? "padding"
            : key === "radius"
              ? "borderRadius"
              : repeat.src === "recent-row"
                ? "height"
                : "width",
        ]);
        writeField(a, repeat, key, value);
      },
      step ? "add" : "drag",
      start,
    );
  };
  const adjust = (k, v, immediate = false) => {
    patch(
      (a) => {
        const field = {
          radius: "borderRadius",
          pad: "padding",
          fill: "background",
          font: "fontSize",
          opacity: "opacity",
          shadow: "effects",
        }[k];
        if (field) clearDetail(a, part, null, null, [field]);
        a.style[part][k] = v;
        if (k === "radius" && a.shared && tokenParts.includes(part)) {
          a.token = v;
          tokenParts.forEach((x) => (a.style[x].radius = v));
        }
      },
      immediate ? "add" : "drag",
    );
  };
  const form = (fields) =>
    patch((a) => {
      a.form = { ...a.form, ...fields, paid: false };
    }, "quiet");
  const focus = (p, selection = null, text = null) => {
    setTextLayer(text);
    if (text) setTab("Design");
    link(selection);
    if (selection) setTab(tab === "Style" ? "Style" : "Design");
    pick(p);
    force("Default");
    pop(null);
    more(false);
    fold(false);
    if (p === "card" && tab === "Motion") setTab("Style");
  };
  const choose = (m) => {
    setMode(m);
    pop(null);
    hold(false);
    force("Default");
    if (m === "edit") fold(false);
    if (m === "compare") setTestOriginal(clone(b.form));
    if (m === "play") {
      setTextLayer(null);
      note("Demo only · No money will move");
    }
    if (stage.current) stage.current.scrollTop = 0;
    if (m === "pin") note("Tap the card to leave a note");
  };
  const restore = (back) => {
    const a = back ? past : future,
      c = back ? future : past;
    if (!a.current.length) return;
    const prev = a.current.pop();
    c.current.push(current.current);
    const boards = prev.boards.map((x) => ({
      ...x,
      form: current.current.boards.find((y) => y.id === x.id)?.form || x.form,
    }));
    apply({ ...prev, boards }, "quiet");
    note(back ? "Undone" : "Redone");
    pop(null);
  };
  const duplicate = () => {
    if (length >= 5)
      return note("Five variants already · Remove one to make space");
    const copy = { ...clone(b), id: uid(), pins: [] };
    apply({ ...doc, boards: [...doc.boards, copy], index: length });
    choose("edit");
    shift([0, 0]);
    note("Created variant " + String.fromCharCode(65 + length));
  };
  const selectBoard = (i, m = "edit") => {
    apply({ ...doc, index: i }, "quiet");
    choose(m);
    shift([0, 0]);
  };
  const removeBoard = (i) => {
    const boards = doc.boards.filter((_, k) => k !== i);
    apply({
      ...doc,
      boards,
      index: Math.max(0, i <= active ? active - 1 : active),
    });
    pop(null);
  };
  const resetPart = () => {
    if (textLayer) {
      patch((a) => clearDetail(a, part, null, textLayer));
      return;
    }
    if (repeat) {
      const existing = b.repeats?.[repeat.src];
      if (!existing && !b.deep) return;
      patch((a) => {
        clearDetail(a, part, repeat, null);
        const rules = a.repeats?.[repeat.src];
        if (!rules) return;
        if (!repeat.all) delete rules[repeat.id];
        if (repeat.all || !Object.keys(rules).length)
          delete a.repeats[repeat.src];
        if (!Object.keys(a.repeats).length) delete a.repeats;
      });
      return;
    }
    if (tab === "Layout") {
      if (JSON.stringify(b.layout) === JSON.stringify(initialLayout)) return;
      patch((a) => (a.layout = clone(initialLayout)));
      note("Reset screen layout");
      return;
    }
    patch((a) => {
      clearDetail(a, part, null, null);
      a.style[part] = clone(base[part]);
      if (tokenParts.includes(part) && a.shared) {
        a.token = 16;
        tokenParts.forEach((p) => (a.style[p].radius = 16));
      }
    });
    note("Reset " + heading.toLowerCase());
  };
  const playMotion = (p = part, node, board = b) => {
    let el = node || get()?.querySelector('[data-k="' + p + '"]') || get();
    if (!el) return;
    press(el, board.style[p]);
  };
  function open(m) {
    clearTimeout(timer.current);
    announce("");
    pop(null);
    hold(false);
    show(m);
    code(false);
    approve(false);
    if (m === "capture") write("Moment " + (doc.captures.length + 1));
    if (m === "note") write("");
  }
  function switchWidth(w) {
    setDevice(w);
    scale(1);
    shift([0, 0]);
    pop(null);
  }
  function reflow(k, order) {
    if (
      !movable(k) ||
      equalOrder(
        order,
        current.current.boards[current.current.index].layout.order,
      )
    )
      return;
    patch((a) => (a.layout.order = order));
    note(parts[k] + " moved · " + (order.indexOf(k) + 1) + " of 4");
  }
  function nudge(delta) {
    if (repeat) return;
    if (!movable(part)) return note("Send stays after the fields");
    const i = b.layout.order.indexOf(part);
    setTab("Layout");
    fold(false);
    reflow(part, moved(b.layout.order, part, clamp(i + delta, 0, 3)));
  }
  function cancelMove() {
    mover.current = null;
    setMoving(null);
  }
  function keep() {
    if (!delta.length) {
      note("Move a block or change its style to keep a draft");
      return;
    }
    if (problems.length) {
      choose("edit");
      if (tab !== "Design") setTab("Layout");
      focus(problems[0].part);
      switchWidth(problems[0].width);
      note("Fix the layout warning before keeping");
      return;
    }
    if (!hasdraft) {
      apply({ ...doc, kept: { ...clone(b), source: sourceText(b) } });
      reason("");
      note("Draft kept on this device");
    }
    open("review");
  }
  const menu = (name) => pop(popup === name ? null : name);
  const reference = {
    ...b,
    id: "original",
    form: testOriginal || b.form,
    style: base,
    repeats: undefined,
    deep: undefined,
    variables: undefined,
    layout: initialLayout,
    pins: [],
  };
  const fboard = compare
    ? testId === "original"
      ? reference
      : doc.boards.find((x) => x.id === testId) || b
    : b;
  const updateForm = (id, fields) => {
    if (id === "original") {
      setTestOriginal({ ...reference.form, paid: false, ...fields });
      return;
    }
    const d = current.current;
    apply(
      {
        ...d,
        boards: d.boards.map((x) =>
          x.id === id
            ? { ...x, form: { ...x.form, paid: false, ...fields } }
            : x,
        ),
      },
      "quiet",
    );
  };
  const modalForm = (k, item = b) => {
    test(item.id);
    if (k === "send") {
      if (item.form.paid) {
        updateForm(item.id, { paid: false });
        return;
      }
      if (
        !Number(item.form.text) ||
        Number(item.form.text) >
          (item.form.account ? 2480 : 8420) * usd[item.form.cur][1]
      )
        return note("Enter a positive amount within your balance");
    }
    open(k);
  };
  const pinAt = (e, k) => {
    let r = e.currentTarget.getBoundingClientRect();
    place({
      x: ((e.clientX - r.left) / r.width) * 100,
      y: ((e.clientY - r.top) / r.height) * 100,
      part: k,
    });
    open("note");
  };
  const togglePin = () => choose(mode === "pin" ? "edit" : "pin");
  const snap = (m) => {
    if (!text.trim()) return;
    if (m === "note") {
      patch((a) => a.pins.push({ ...anchor, text: text.trim() }));
      choose("edit");
      note("Pin saved in this prototype");
    }
    if (m === "capture") {
      apply({
        ...doc,
        captures: [{ name: text.trim(), b: clone(b) }, ...doc.captures],
      });
      note("Captured “" + text.trim() + "”");
    }
    show("");
  };
  const loadCap = (c) => {
    patch((a) =>
      Object.assign(
        a,
        { repeats: undefined, deep: undefined, variables: undefined },
        clone(c.b),
        {
          id: a.id,
          form: a.form,
        },
      ),
    );
    choose("edit");
    show("");
    note("Restored " + c.name);
  };
  effect(() => {
    if (first.current) return;
    let id = setTimeout(() => {
      try {
        localStorage.setItem(storage, JSON.stringify(doc));
      } catch {
        temp(true);
      }
    }, 180);
    return () => clearTimeout(id);
  }, [doc]);
  effect(() => {
    const on = () => {
      cancelMove();
      resize([innerWidth, innerHeight]);
      shift([0, 0]);
    };
    const outside = (e) => {
      if (!e.target.closest("[data-menu]")) pop(null);
    };
    const blur = () => {
      mover.current = null;
      setMoving(null);
      hold(false);
      finish();
    };
    window.addEventListener("resize", on);
    window.addEventListener("pointerdown", outside);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("resize", on);
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", blur);
    };
  }, []);
  effect(() => {
    const keys = (e) => {
      if (first.current || e.target.closest?.("[contenteditable=true]")) return;
      const k = e.key.toLowerCase(),
        cmd = e.metaKey || e.ctrlKey;
      if (mover.current) {
        if (k === "escape") cancelMove();
        return;
      }
      if (
        !modal &&
        edit &&
        e.altKey &&
        ["arrowdown", "arrowup"].includes(k) &&
        !e.target.matches("input,textarea,select")
      ) {
        e.preventDefault();
        nudge(k === "arrowup" ? -1 : 1);
        return;
      }
      if (k === "tab" && modal) {
        const list = Array.from(
          document.querySelectorAll(
            ".dialog button:not(:disabled), .dialog input:not(:disabled)",
          ),
        );
        if (
          !list.includes(document.activeElement) ||
          document.activeElement === list[e.shiftKey ? 0 : list.length - 1]
        ) {
          e.preventDefault();
          list[e.shiftKey ? list.length - 1 : 0]?.focus();
        }
        return;
      }
      if (k === "escape") {
        if (modal) show("");
        else if (popup) pop(null);
        else if (!edit) choose("edit");
        else fold(!folded);
        return;
      }
      if (modal || e.target.matches("input,textarea,select") || e.altKey)
        return;
      if (cmd) {
        if (k === "z") {
          e.preventDefault();
          restore(!e.shiftKey);
        }
        if (k === "d") {
          e.preventDefault();
          duplicate();
        }
        return;
      }
      if (e.repeat) return;
      if (k === "o" && !compare) hold(true);
      if (k === "e") choose("edit");
      if (k === "i") choose("play");
      if (k === "t") theme(!dark);
      if (k === "c") open("capture");
      if (k === "k") keep();
      if (k === "r" && hasdraft) open("review");
      if (k === "l") togglePin();
      if (k === "0") {
        scale(1);
        shift([0, 0]);
      }
      if (k === "[") fold(!folded);
      if (k === "?" || k === "h") open("help");
      if (k === " " && !e.target.closest("button") && edit) {
        e.preventDefault();
        playMotion();
      }
    };
    const up = (e) => {
      if (e.key.toLowerCase() === "o") hold(false);
    };
    document.addEventListener("keydown", keys);
    document.addEventListener("keyup", up);
    return () => {
      document.removeEventListener("keydown", keys);
      document.removeEventListener("keyup", up);
    };
  });
  layout(() => {
    if (compare) return;
    const card = get();
    if (!card) return;
    const owner =
      part === "card" ? card : card.querySelector('[data-k="' + part + '"]');
    const currentPart =
      (textLayer
        ? card.querySelector('[data-node-id="' + textLayer.id + '"]')
        : repeat
          ? card.querySelector(selector(repeat.src, repeat.id))
          : owner) ??
      owner ??
      card;
    const calc = () => {
      let r = card.getBoundingClientRect(),
        box = currentPart.getBoundingClientRect();
      const maxHeight = mobile
        ? H - 154 - (panelOn ? Math.min(324, H * 0.405) : 0)
        : H - 236;
      const maxWidth = W - (mobile ? 34 : panelOn ? rail.width + 112 : 160);
      const factor =
        Math.max(
          0.13,
          Math.min(
            1,
            maxHeight / card.offsetHeight,
            maxWidth / card.offsetWidth,
          ),
        ) * zoom;
      const X =
          (W - (panelOn && !mobile ? rail.width + 16 : 0)) / 2 +
          offset[0] +
          (panelOn && !mobile ? 16 : 0),
        Y =
          (mobile
            ? (H - (panelOn ? Math.min(324, H * 0.405) : 0)) / 2 + 60
            : H / 2 - 5) + offset[1];
      const g = {
        factor,
        X,
        Y,
        w: r.width,
        h: r.height,
        x: box.left,
        y: box.top,
        r: box.right,
        t: box.bottom,
        cx: r.left,
        cy: r.top,
      };
      setGeo((prev) => (JSON.stringify(prev) === JSON.stringify(g) ? prev : g));
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(card);
    ro.observe(currentPart);
    return () => ro.disconnect();
  }, [
    part,
    textLayer,
    rail.width,
    repeat,
    mode,
    doc,
    folded,
    W,
    H,
    zoom,
    offset,
    orig,
    pageWidth,
    moving?.order,
    geometry?.factor,
    geometry?.X,
    geometry?.Y,
    dark,
    tab,
  ]);
  const G = geometry || { factor: 1, X: W / 2, Y: H / 2, w: 410, h: 494 },
    ui = mobile ? "mobile" : "wide";
  const handle = (e, n) => {
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    slide(true);
    drag.current = { start: e.clientX, prev: s.radius, n };
  };
  const move = (e) => {
    if (!drag.current) return;
    let d = drag.current;
    adjust(
      "radius",
      clamp(
        Math.round(d.prev + ((e.clientX - d.start) * d.n) / G.factor),
        0,
        ranges[part][0][1],
      ),
    );
  };
  const stop = () => {
    drag.current = null;
    finish();
  };
  effect(() => {
    if (modal && !["note", "capture"].includes(modal))
      document
        .querySelector(".dialog .title button")
        ?.focus({ preventScroll: true });
  }, [modal]);
  const originalProps = {
    onPointerDown: (e) => {
      e.currentTarget.setPointerCapture(e.pointerId);
      hold(true);
    },
    onPointerUp: () => hold(false),
    onPointerCancel: () => hold(false),
    onLostPointerCapture: () => hold(false),
    onKeyDown: (e) => {
      if ([" ", "Enter"].includes(e.key)) hold(true);
    },
    onKeyUp: () => hold(false),
    onContextMenu: (e) => e.preventDefault(),
  };
  const slider = (k, r, l) => (
    <Slider
      key={part + k}
      id={k}
      label={l}
      min={r[0]}
      max={r[1]}
      value={s[k]}
      change={(v) => adjust(k, v)}
      finish={finish}
    />
  );
  function beginMove(e, k, source) {
    if (
      !edit ||
      orig ||
      !movable(k) ||
      mover.current ||
      e.button !== 0 ||
      !e.isPrimary ||
      e.target.closest(".pin,.handle,.nudge")
    )
      return;
    if (
      source === "list" &&
      mobile &&
      e.clientX - e.currentTarget.getBoundingClientRect().left > 40
    )
      return;
    const rects = (sel) =>
      b.layout.order.map((key) =>
        document.querySelector(sel + key + '"]').getBoundingClientRect(),
      );
    const screen = rects('.object [data-k="');
    const list =
      panelOn && tab === "Layout" ? rects('.layers [data-layer="') : null;
    const frame = get().getBoundingClientRect();
    const d = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      k,
      source,
      screen,
      list,
      frame,
      listFrame:
        list && document.querySelector(".layers").getBoundingClientRect(),
      order: b.layout.order,
    };
    mover.current = d;
  }
  effect(() => {
    function preview(ev) {
      const d = mover.current;
      if (!d || d.id !== ev.pointerId) return;
      const x = ev.clientX,
        y = ev.clientY;
      if (!d.started && Math.hypot(x - d.x, y - d.y) < 6) return;
      if (!d.started) {
        d.started = true;
        focus(d.k);
        if (tab !== "Layout") setTab("Layout");
      }
      const within = (r) =>
        r &&
        x >= r.left - 10 &&
        x <= r.right + 10 &&
        y >= r.top - 10 &&
        y <= r.bottom + 10;
      let boxes = within(d.frame)
        ? d.screen
        : within(d.listFrame)
          ? d.list
          : null;
      const inside = !!boxes;
      let index = d.order.indexOf(d.k);
      if (inside) {
        let distance = Infinity;
        boxes.forEach((rect, i) => {
          const dist = Math.hypot(
            x - (rect.left + rect.right) / 2,
            y - (rect.top + rect.bottom) / 2,
          );
          if (dist < distance) {
            distance = dist;
            index = i;
          }
        });
      }
      if (d.last?.index !== index || inside !== d.last?.inside)
        d.proposal = moved(d.order, d.k, index);
      d.last = { order: d.proposal, k: d.k, x, y, index, inside };
      setMoving(d.last);
    }
    function done(ev) {
      const d = mover.current;
      if (!d || d.id !== ev.pointerId) return;
      if (ev.type === "pointerup" && d.started) preview(ev);
      cancelMove();
      if (!d.started) return;
      const swallow = (e) => {
        e.preventDefault();
        e.stopPropagation();
      };
      window.addEventListener("click", swallow, { once: true, capture: true });
      setTimeout(() => window.removeEventListener("click", swallow, true), 100);
      if (ev.type === "pointerup" && d.last.inside) reflow(d.k, d.last.order);
      else note("Move cancelled");
    }
    window.addEventListener("pointermove", preview, true);
    window.addEventListener("pointerup", done, true);
    window.addEventListener("pointercancel", done, true);
    return () => {
      window.removeEventListener("pointermove", preview, true);
      window.removeEventListener("pointerup", done, true);
      window.removeEventListener("pointercancel", done, true);
    };
  });
  layout(() => {
    let live = true;
    const check = () => {
      if (!live || !measures.current) return;
      const found = [];
      for (const screen of measures.current.querySelectorAll(".transfer")) {
        const width = screen.parentElement.offsetWidth;
        if (
          screen.offsetWidth > width + 1 ||
          screen.scrollWidth > screen.clientWidth + 2 ||
          screen.scrollHeight > screen.clientHeight + 2
        )
          found.push({ part: "card", width, reason: "overflows" });
        const bounds = screen.getBoundingClientRect();
        const blocks = Array.from(screen.querySelectorAll(".flow .part"));
        blocks.forEach((node, i) => {
          const r = node.getBoundingClientRect();
          const overflow =
            r.left < bounds.left - 1 ||
            r.right > bounds.right + 1 ||
            r.top < bounds.top - 1 ||
            r.bottom > bounds.bottom + 1 ||
            node.scrollHeight > node.clientHeight + 2 ||
            [
              node,
              ...node.querySelectorAll(
                "input, .figure, .recent, .bankbottom,.recipient strong",
              ),
            ].some(
              (el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2,
            );
          const overlap = blocks.slice(0, i).some((other) => {
            const q = other.getBoundingClientRect();
            return (
              Math.min(r.right, q.right) > Math.max(r.left, q.left) + 1 &&
              Math.min(r.bottom, q.bottom) > Math.max(r.top, q.top) + 1
            );
          });
          if (overflow || overlap)
            found.push({
              part: node.dataset.k,
              width,
              reason: overflow ? "overflows" : "overlaps",
            });
        });
      }
      report((p) => (JSON.stringify(p) === JSON.stringify(found) ? p : found));
    };
    check();
    document.fonts.ready.then(check);
    return () => {
      live = false;
    };
  }, [b, dark, moving?.order]);
  const watchIssue = problems[0];
  const widthSwitch = (
    <div className="width-switch" aria-label="Screen width">
      {[
        [816, Monitor, "Desktop"],
        [390, Smartphone, "Phone"],
      ].map(([width, icon, label]) => (
        <B
          key={width}
          i={icon}
          aria-pressed={pageWidth === width}
          label={label + " · " + width + " px"}
          onClick={() => switchWidth(width)}
        >
          {label}
        </B>
      ))}
    </div>
  );
  const layoutPane = (
    <div className="arrange">
      <div className="arrhead">
        <b>Reading order</b>
        {mobile ? (
          <B
            label="Switch screen width"
            i={pageWidth === 390 ? Smartphone : Monitor}
            size={15}
            onClick={() => switchWidth(pageWidth === 390 ? 816 : 390)}
          >
            {pageWidth} px {ic(ArrowDownUp, 13)}
          </B>
        ) : (
          <span>{pageWidth} px</span>
        )}
      </div>
      <div className="layers">
        {nodesFor(visual).map((k, index) => (
          <div
            key={k}
            className={
              "layer" +
              (part === k ? " picked" : "") +
              (moving?.k === k ? " lifting" : "")
            }
            data-layer={k}
            onPointerDown={(e) => beginMove(e, k, "list")}
          >
            <B
              className="layername"
              aria-pressed={part === k}
              onClick={() => focus(k)}
              label={"Select " + parts[k]}
            >
              {ic(movable(k) ? GripVertical : LockKeyhole, 15)}
              {ic(icons[k], 16)}
              {parts[k]}
            </B>
            {part === k && movable(k) ? (
              <span className="nudge">
                <B
                  i={ArrowUp}
                  size={16}
                  label="Move earlier (Alt + ↑)"
                  disabled={index === 0}
                  onClick={() => nudge(-1)}
                />
                <B
                  i={ArrowDown}
                  size={16}
                  label="Move later (Alt + ↓)"
                  disabled={index === 3}
                  onClick={() => nudge(1)}
                />
              </span>
            ) : (
              <small>{k === "send" ? "Last" : index + 1}</small>
            )}
          </div>
        ))}
      </div>
      <div className="movenote">
        {part === "send"
          ? "Send stays after the fields. You can still change its style and motion."
          : "Drag a block here or on the screen. Send stays last."}
      </div>
      <div className="layoutoptions">
        <div className="layouth">
          <label>Desktop</label>
          <div className="switchgroup">
            {[
              [2, Columns2, "Columns"],
              [1, Rows2, "Stack"],
            ].map(([n, icon, title]) => (
              <B
                i={icon}
                size={15}
                key={n}
                aria-pressed={b.layout.columns === n}
                onClick={() => {
                  if (n !== b.layout.columns)
                    patch((a) => (a.layout.columns = n));
                  switchWidth(816);
                }}
              >
                {title}
              </B>
            ))}
          </div>
        </div>
        <Slider
          id="gap"
          min={8}
          max={32}
          value={b.layout.gap}
          change={(v) => patch((a) => (a.layout.gap = v), "drag")}
          finish={finish}
        />
      </div>
      {mobile && widthSwitch}
      <div
        className={"checks" + (problems.length ? " issue" : "")}
        aria-live="polite"
      >
        {problems.length ? (
          <>
            {ic(TriangleAlert, 16)}
            <button
              onClick={() => {
                switchWidth(problems[0].width);
                focus(problems[0].part);
                setTab("Style");
              }}
            >
              {parts[problems[0].part]} {problems[0].reason} at{" "}
              {problems[0].width}px. Adjust style ↗
            </button>
          </>
        ) : (
          <>
            {ic(CheckCircle2, 16)}
            <span>Fits at 390 and 816 px</span>
          </>
        )}
      </div>
    </div>
  );
  layout(() => {
    if (panelOn && panel.current)
      panel.current.querySelector(".inspectscroll").scrollTop = 0;
  }, [tab, panelOn, part, textLayer, repeat?.src]);
  const [shx, shy] = [G.r, G.y + (G.t - G.y) / 2],
    endX = W - rail.width - 20;
  const modes = (
    <div className="pod modes">
      <B
        i={MousePointer2}
        className={edit ? "on" : ""}
        onClick={() => choose("edit")}
        label="Edit (E)"
      >
        Edit
      </B>
      <B
        i={Play}
        className={mode === "play" ? "on" : ""}
        onClick={() => choose("play")}
        label="Interact (I)"
      >
        Interact
      </B>
      <i />
      <B
        i={MessageSquarePlus}
        className={mode === "pin" ? "on" : ""}
        onClick={togglePin}
        label="Pin a note (L)"
      />
    </div>
  );
  return (
    <main
      className={
        ui +
        (dark ? " dark" : "") +
        (compare ? " comparing" : "") +
        (panelOn ? " opened" : "") +
        (moving ? " moving" : "")
      }
      data-mode={mode}
    >
      <div
        className="grid"
        style={{ backgroundPosition: offset[0] + "px " + offset[1] + "px" }}
      />
      <div inert aria-hidden="true" ref={measures} className="probes">
        {[390, 816].map((width) => (
          <div key={width} style={{ width, position: "relative" }}>
            <Card board={visual} width={width} dark={dark} />
          </div>
        ))}
      </div>
      <header>
        <div data-menu="" className="pod project">
          <B
            className="brand"
            label="Studio OS · Project menu"
            onClick={() => menu("project")}
          >
            <img alt="" src={LOGO} />
            <span>Matter</span>
            {ic(ChevronDown, 14)}
          </B>
          <i />
          <span className="breadcrumb">Send money</span>
          {popup === "project" && (
            <div className="menu left">
              <small>Studio OS · Prototype</small>
              <B i={LayoutList} onClick={() => open("handoff")}>
                Try an agent request
              </B>
              <B i={Camera} onClick={() => open("saved")}>
                Captures ({doc.captures.length})
              </B>
              <B i={Code2} onClick={() => open("source")}>
                Component details
              </B>
              <B i={CircleHelp} onClick={() => open("help")}>
                How to play
              </B>
              <B i={RotateCcw} onClick={() => open("reset")}>
                Restart prototype
              </B>
            </div>
          )}
        </div>
        {!mobile && modes}
        <div className="pod actions">
          <B
            i={Undo2}
            disabled={!past.current.length}
            label="Undo (⌘Z)"
            onClick={() => restore(true)}
          />
          <B
            i={Redo2}
            disabled={!future.current.length}
            label="Redo (⇧⌘Z)"
            onClick={() => restore(false)}
          />
          <i />
          <B i={Camera} label="Capture (C)" onClick={() => open("capture")}>
            {!mobile ? "Capture" : null}
          </B>
          <B className="ink" i={hasdraft ? Code2 : Check} onClick={keep}>
            {hasdraft ? "Review" : "Keep"}
          </B>
        </div>
      </header>
      {compare ? (
        <section className="compare">
          <div className="compareintro">
            <h2>Compare</h2>
            <p>Try each version, then choose one to edit.</p>
          </div>
          <div className="comparegrid">
            {[reference, ...doc.boards].map((x, i) => (
              <div
                className={"version" + (i === active + 1 ? " current" : "")}
                key={x.id}
              >
                <div>
                  <b>
                    {i ? "Variant " + String.fromCharCode(64 + i) : "Original"}
                  </b>
                  {i > 0 && length > 1 && (
                    <B
                      i={Trash2}
                      label="Remove variant"
                      onClick={() => removeBoard(i - 1)}
                    />
                  )}
                </div>
                <div className="choose">
                  <Mini
                    b={x}
                    width={pageWidth}
                    orig={i === 0}
                    dark={dark}
                    live={{
                      mode: "play",
                      setForm: (fields) => updateForm(x.id, fields),
                      openForm: (k) => modalForm(k, x),
                      animate: (k, el) => playMotion(k, el, x),
                      viewNote: (j) => {
                        selectBoard(i - 1);
                        place({ ...x.pins[j], index: j });
                        open("viewnote");
                      },
                    }}
                  />
                </div>
                <B
                  className="editchoice"
                  i={i ? MousePointer2 : Copy}
                  onClick={() => {
                    if (!i) {
                      if (length === 5)
                        return note("Remove a variant to make room");
                      const fresh = make();
                      fresh.form = clone(reference.form);
                      apply({
                        ...doc,
                        boards: [...doc.boards, fresh],
                        index: length,
                      });
                      choose("edit");
                    } else selectBoard(i - 1);
                  }}
                >
                  {i
                    ? "Edit variant " + String.fromCharCode(64 + i)
                    : "Duplicate original"}
                </B>
              </div>
            ))}
          </div>
        </section>
      ) : (
        <div
          className={
            "space" +
            (mobile && mode === "play" && pageWidth === 390
              ? " playingPhone"
              : "")
          }
          ref={stage}
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget || mobile) return;
            let x = e.clientX,
              y = e.clientY,
              a = offset;
            e.currentTarget.setPointerCapture(e.pointerId);
            e.currentTarget.onpointermove = (ev) =>
              shift([
                clamp(a[0] + ev.clientX - x, -W * 0.28, W * 0.28),
                clamp(a[1] + ev.clientY - y, -H * 0.32, H * 0.32),
              ]);
            e.currentTarget.onlostpointercapture = () => {
              e.currentTarget.onpointermove = null;
            };
          }}
        >
          <div
            className="object"
            data-canvas-item-id="matter"
            onPointerDownCapture={(e) =>
              !e.target.closest("[data-src]") &&
              beginMove(e, e.target.closest("[data-k]")?.dataset.k, "screen")
            }
            style={{
              width: pageWidth,
              "--phone-scale": Math.min(1, (W - 16) / pageWidth),
              left: G.X,
              top: G.Y,
              transform: "translate(-50%,-50%) scale(" + G.factor + ")",
            }}
          >
            <Card
              board={visual}
              width={pageWidth}
              mode={mode}
              part={part}
              original={orig}
              dark={dark}
              select={focus}
              repeat={repeat}
              textLayer={textLayer}
              setForm={form}
              openForm={modalForm}
              onPin={pinAt}
              viewNote={(i) => {
                place({ ...b.pins[i], index: i });
                open("viewnote");
              }}
              forced={forced}
              animate={playMotion}
            />
          </div>
          {!mobile && (
            <div
              className="canvaslabel"
              style={{
                left: G.X - G.w / 2,
                top: G.Y - G.h / 2 - 39,
                width: G.w,
              }}
            >
              <B
                i={Component}
                size={16}
                onClick={() => {
                  choose("edit");
                  focus("card");
                }}
              >
                Send money
                {length > 1 ? " · " + String.fromCharCode(65 + active) : ""}
              </B>
              {widthSwitch}
              <span className="live">
                <em />
                {orig ? "Original" : "Live"}
              </span>
            </div>
          )}
          {edit && !orig && geometry && (
            <>
              <div
                className={
                  "outline" +
                  (repeat ? " repeat-outline" : "") +
                  (repeat?.src === "recent-avatar" ? " small-part" : "")
                }
                style={{
                  left: G.x - 4,
                  top: G.y - 4,
                  width: G.r - G.x + 8,
                  height: G.t - G.y + 8,
                }}
              >
                {repeat && (
                  <RepeatHandles
                    target={repeat}
                    board={b}
                    scale={G.factor}
                    change={changeRepeat}
                    finish={finish}
                    cancel={cancelDrag}
                  />
                )}
                {!repeat && tab === "Layout" && movable(part) && !moving && (
                  <button
                    className="dragTab"
                    tabIndex={-1}
                    title="Drag to move"
                    aria-label={"Drag " + heading}
                    onPointerDown={(e) => beginMove(e, part, "handle")}
                  >
                    {ic(GripVertical, 18)}
                  </button>
                )}
                {!repeat &&
                  !textLayer &&
                  tab !== "Layout" &&
                  [1, -1].map((n) => (
                    <button
                      tabIndex={-1}
                      aria-label="Drag to change radius"
                      title="Drag inward to round the corners"
                      className={"handle " + (n > 0 ? "west" : "east")}
                      key={n}
                      onPointerDown={(e) => handle(e, n)}
                      onPointerMove={move}
                      onLostPointerCapture={stop}
                      onPointerUp={stop}
                      onPointerCancel={stop}
                    />
                  ))}
                {!repeat && !textLayer && tab !== "Layout" && (
                  <>
                    <span className="corner sw" />
                    <span className="corner se" />
                  </>
                )}
                {sliding && <span className="measurement">{s.radius} px</span>}
              </div>
              {panelOn && !mobile && !moving && shx < endX - 44 && (
                <svg className="wire" width={W} height={H}>
                  <path
                    d={
                      "M " +
                      (shx + 4) +
                      " " +
                      shy +
                      " C " +
                      (shx + (endX - shx) * 0.47) +
                      " " +
                      shy +
                      " " +
                      (endX - (endX - shx) * 0.37) +
                      " " +
                      H / 2 +
                      " " +
                      endX +
                      " " +
                      H / 2
                    }
                  />
                  <circle cx={shx + 4} cy={shy} r={3.5} />
                  <circle cx={endX} cy={H / 2} r={3.5} />
                </svg>
              )}
            </>
          )}
        </div>
      )}
      {moving && (
        <div
          className="dragCaption"
          style={{
            left: clamp(moving.x + 16, 8, W - 198),
            top: clamp(moving.y - 52, 12, H - 54),
          }}
        >
          {ic(moving.inside ? GripVertical : X, 16)}
          {moving.inside
            ? parts[moving.k] + " · " + (moving.index + 1)
            : "Release to cancel"}
        </div>
      )}
      {mobile && !compare && (
        <div className="mobiletools">
          {modes}
          <div className="pod">
            <B
              i={dark ? Moon : Sun}
              label="Toggle theme (T)"
              onClick={() => theme(!dark)}
            />
            <B
              i={edit && !folded ? PanelRightClose : Settings2}
              label="Toggle inspector"
              onClick={() => {
                if (!edit) choose("edit");
                else fold(!folded);
              }}
            />
            <B i={Columns2} label="Compare" onClick={() => choose("compare")} />
          </div>
        </div>
      )}
      {panelOn && (
        <aside
          ref={panel}
          className="inspector full-rail"
          style={{ "--rail-width": rail.width + "px" }}
        >
          {!mobile && (
            <div
              {...rail.handleProps}
              aria-label="Resize inspector panel"
              className="rail-resize"
            />
          )}
          <div className="inshead">
            <div className="selector" data-menu="">
              <B i={Icon} onClick={() => menu("part")} label="Select part">
                {heading}
                {ic(ChevronDown, 14)}
              </B>
              {popup === "part" && (
                <div className="menu left">
                  {Object.keys(parts).map((p) => (
                    <B i={icons[p]} key={p} onClick={() => focus(p)}>
                      {parts[p]}
                      {p === part && ic(Check, 15)}
                    </B>
                  ))}
                </div>
              )}
            </div>
            <div className="short">
              <B
                i={RotateCcw}
                label={
                  tab === "Layout" ? "Reset layout" : "Reset selected part"
                }
                onClick={resetPart}
              />
              <B
                i={mobile ? ChevronDown : PanelRightClose}
                label="Collapse inspector ([)"
                onClick={() => fold(true)}
              />
            </div>
          </div>
          <div className="rail-tabs tabs">
            {["Design", "Layout", "Tune"].map((t) => (
              <B
                key={t}
                aria-pressed={
                  tab === t ||
                  (t === "Tune" && ["Style", "Motion"].includes(tab))
                }
                className={
                  tab === t ||
                  (t === "Tune" && ["Style", "Motion"].includes(tab))
                    ? "current"
                    : ""
                }
                onClick={() => {
                  if (t !== "Design") setTextLayer(null);
                  if (t === "Layout") link(null);
                  setTab(t === "Tune" ? "Style" : t);
                }}
              >
                {t}
              </B>
            ))}
          </div>
          <div
            className={
              "inspectscroll" + (tab === "Design" ? " full-scroll" : "")
            }
          >
            {!repeat && ["Style", "Motion"].includes(tab) && (
              <div className="tabs">
                {["Style", "Motion"].map((t) => (
                  <B
                    key={t}
                    onClick={() => setTab(t)}
                    className={tab === t ? "current" : ""}
                  >
                    {t}
                  </B>
                ))}
              </div>
            )}
            {tab !== "Layout" && watchIssue && (
              <div className="warning" role="status">
                {ic(TriangleAlert, 17)}
                <span>
                  {parts[watchIssue.part]} {watchIssue.reason} at{" "}
                  {watchIssue.width}px.
                </span>
                <B onClick={() => switchWidth(watchIssue.width)}>Show</B>
              </div>
            )}
            {repeat && (
              <div className="scope-bar repeat-pane">
                <div className="tabs" role="group" aria-label="Change scope">
                  {[
                    [true, "All " + transfers.length],
                    [false, "Only this one"],
                  ].map(([all, label]) => (
                    <B
                      key={label}
                      aria-pressed={repeat.all === all}
                      className={repeat.all === all ? "current" : ""}
                      onClick={() => link({ ...repeat, all })}
                    >
                      {label}
                    </B>
                  ))}
                </div>
                <div className="repeat-info" role="status">
                  {ic(repeat.all ? Link2 : MousePointer2, 16)}
                  {repeat.all
                    ? "All " + transfers.length + " change together"
                    : "Only " +
                      contacts[
                        transfers.find((t) => t.id === repeat.id).who
                      ][0] +
                      " changes"}
                </div>
              </div>
            )}
            {tab === "Design" ? (
              <>
                {((textNodes[part] &&
                  (part !== "send" ||
                    (!b.form.paid &&
                      +b.form.text > 0 &&
                      +b.form.text <=
                        (b.form.account === 0 ? 8420 : 2480) *
                          usd[b.form.cur][1]))) ||
                  repeat) && (
                  <div className="layer-entry">
                    {repeat ? (
                      <B
                        i={repeat.src === "recent-row" ? UserRound : Rows2}
                        onClick={() =>
                          link({
                            ...repeat,
                            src:
                              repeat.src === "recent-row"
                                ? "recent-avatar"
                                : "recent-row",
                          })
                        }
                      >
                        {repeat.src === "recent-row" ? "Avatar" : "Row"}
                      </B>
                    ) : textLayer ? (
                      <B i={ArrowLeft} onClick={() => focus(part)}>
                        {parts[part]}
                      </B>
                    ) : (
                      <B
                        i={TypeIcon}
                        onClick={() => focus(part, null, textNodes[part])}
                      >
                        {textNodes[part].title}
                      </B>
                    )}
                  </div>
                )}
                <FullInspector
                  key={[
                    b.id,
                    part,
                    repeat?.id,
                    repeat?.src,
                    repeat?.all,
                    textLayer?.id,
                  ].join("/")}
                  node={nodeFor(b, part, repeat, textLayer, heading)}
                  variables={b.variables}
                  zoom={G.factor}
                  dark={dark}
                  forced={forced}
                  force={force}
                  onEdit={(before, after, variables, firstEdit) =>
                    patch(
                      (a) =>
                        editNode(
                          a,
                          part,
                          repeat,
                          textLayer,
                          before,
                          after,
                          variables,
                        ),
                      firstEdit ? "add" : "quiet",
                    )
                  }
                />
              </>
            ) : repeat ? (
              <div className="repeat-pane">
                <div className="sliders">
                  {Object.entries(sources[repeat.src].fields).map(
                    ([key, field]) => (
                      <Slider
                        key={repeat.src + repeat.id + key}
                        id={key}
                        label={field.label}
                        min={field.min}
                        max={field.max}
                        value={readField(b, repeat, key)}
                        change={(v) => changeRepeat(key, v)}
                        finish={finish}
                      />
                    ),
                  )}
                </div>
                <div className="checks">
                  {!problems.length && (
                    <>
                      {ic(CheckCircle2, 16)}
                      <span>Fits at 390 and 816 px</span>
                    </>
                  )}
                </div>
                <div className="repeat-nav">
                  <B
                    i={ArrowLeft}
                    onClick={() => {
                      focus("activity");
                      setTab("Layout");
                    }}
                  >
                    Recent transfers
                  </B>
                  <B
                    i={repeat.src === "recent-row" ? UserRound : Rows2}
                    onClick={() =>
                      link({
                        ...repeat,
                        src:
                          repeat.src === "recent-row"
                            ? "recent-avatar"
                            : "recent-row",
                      })
                    }
                  >
                    {repeat.src === "recent-row" ? "Avatar" : "Row"}
                  </B>
                </div>
              </div>
            ) : tab === "Layout" ? (
              layoutPane
            ) : tab === "Style" ? (
              <>
                <div className="fillrow">
                  <span>Fill</span>
                  <button
                    className="hex"
                    onClick={() =>
                      panel.current.querySelector(".custom").click()
                    }
                  >
                    {s.fill}
                  </button>
                </div>
                <div className="palette">
                  {bg.map((x) => (
                    <button
                      key={x}
                      aria-pressed={x === s.fill}
                      aria-label={"Fill " + x}
                      style={{ "--swatch": x }}
                      onClick={() => adjust("fill", x, true)}
                    >
                      <span>{x === s.fill && ic(Check, 15)}</span>
                    </button>
                  ))}
                  <label className="picker" title="Custom color">
                    <input
                      className="custom"
                      aria-label="Custom fill"
                      type="color"
                      value={s.fill}
                      onChange={(e) => {
                        adjust("fill", e.target.value.toUpperCase());
                        finish();
                      }}
                    />
                  </label>
                </div>
                <div className="sliders">
                  {slider("radius", ranges[part][0])}
                  {slider("pad", ranges[part][1])}
                  {slider("font", ranges[part][2])}
                  {advanced && (
                    <>
                      {slider("opacity", [30, 100])}
                      {slider("shadow", [0, 80])}
                    </>
                  )}
                </div>
                <B
                  i={advanced ? ChevronUp : ChevronDown}
                  size={14}
                  onClick={() => more(!advanced)}
                  className="more"
                >
                  {advanced ? "Fewer controls" : "More controls"}
                </B>
                {tokenParts.includes(part) && (
                  <div className="binding">
                    <button
                      onClick={() => open("scope")}
                      className="scope"
                      title="Link the corner radius across three parts"
                    >
                      {ic(Link2, 16)}
                      <span>
                        <b>{b.shared ? "Shared token" : "This component"}</b>
                        <code>--radius-control</code>
                      </span>
                      {ic(ChevronRight, 16)}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="fillrow">
                  <span>Spring return</span>
                  <span className="muted">Preview</span>
                </div>
                <Curve
                  s={s}
                  change={adjust}
                  finish={finish}
                  test={() => playMotion()}
                />
                <div className="sliders">
                  {slider("depth", [1, 18])}
                  {slider("bounce", [0, 100])}
                </div>
                <B
                  className="soft full test"
                  i={Play}
                  onClick={() => playMotion()}
                >
                  Test press <kbd>Space</kbd>
                </B>
                <p className="hint">Plays the movement only. No action runs.</p>
              </>
            )}
            {mobile && (
              <div className="mobilemore">
                <B i={Copy} onClick={duplicate}>
                  Duplicate
                </B>
                <B i={Layers} onClick={() => open("state")}>
                  {forced}
                </B>
                <B i={History} onClick={() => open("saved")}>
                  Captures
                </B>
              </div>
            )}
          </div>
          <div className="under">
            {tab === "Design" && (
              <div className="rail-fit">
                {watchIssue ? (
                  <>
                    {ic(TriangleAlert, 15)}
                    {parts[watchIssue.part]} {watchIssue.reason} at{" "}
                    {watchIssue.width}px
                  </>
                ) : (
                  <>{ic(CheckCircle2, 15)} Fits at 390 and 816 px</>
                )}
              </div>
            )}
            <B
              label="Hold original (O)"
              i={SquareSplitHorizontal}
              className={"full soft hold" + (orig ? " on" : "")}
              {...originalProps}
            >
              {orig ? "Showing original" : "Hold original"} <kbd>O</kbd>
            </B>
          </div>
        </aside>
      )}
      {!mobile && (
        <div className="pod zoom">
          <B
            i={Minus}
            label="Zoom out"
            disabled={zoom <= 0.6}
            onClick={() => scale(Math.max(0.6, zoom - 0.1))}
          />
          <B
            className="percentage"
            label="Reset zoom and position (0)"
            onClick={() => {
              scale(1);
              shift([0, 0]);
            }}
          >
            {Math.round(zoom * 100)}%
          </B>
          <B
            i={Plus}
            label="Zoom in"
            disabled={zoom >= 1.55}
            onClick={() => scale(Math.min(1.6, zoom + 0.1))}
          />
          <i />
          <B
            i={Focus}
            label="Fit to view"
            onClick={() => {
              scale(1);
              shift([0, 0]);
            }}
          />
        </div>
      )}
      {(!mobile || compare) && (
        <div className="pod tools" data-menu="">
          {compare ? (
            <>
              <B i={ArrowLeft} onClick={() => choose("edit")}>
                Back to editing
              </B>
              <i />
              <B i={Copy} onClick={duplicate}>
                Duplicate
              </B>
            </>
          ) : (
            <>
              <div className="selector">
                <B i={Layers} onClick={() => menu("state")}>
                  {forced}
                  {ic(ChevronDown, 14)}
                </B>
                {popup === "state" && (
                  <div className="menu up left">
                    <small>Preview state</small>
                    {["Default", "Hover", "Pressed", "Focus", "Disabled"].map(
                      (k) => (
                        <B
                          key={k}
                          onClick={() => {
                            force(k);
                            pop(null);
                          }}
                        >
                          {k}
                          {k === forced && ic(Check, 15)}
                        </B>
                      ),
                    )}
                  </div>
                )}
              </div>
              <i />
              <B
                i={dark ? Moon : Sun}
                label="Toggle theme (T)"
                onClick={() => theme(!dark)}
              >
                {dark ? "Dark" : "Light"}
              </B>
              <i />
              <B i={Copy} onClick={duplicate} label="Duplicate (⌘D)">
                Duplicate
              </B>
              <B
                i={Columns2}
                label="Compare versions"
                onClick={() => choose("compare")}
              >
                Compare{length > 1 ? " · " + length : ""}
              </B>
              {edit && folded && (
                <>
                  <i />
                  <B
                    i={PanelRightOpen}
                    label="Open inspector"
                    onClick={() => fold(false)}
                  />
                </>
              )}
            </>
          )}
        </div>
      )}
      {!mobile && (
        <div className="pod helper">
          <B i={History} label="Saved moments" onClick={() => open("saved")} />
          <B
            i={CircleHelp}
            label="Help & shortcuts (?)"
            onClick={() => open("help")}
          />
        </div>
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
      {modal && (
        <div
          className="scrim"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) show("");
          }}
        >
          <div
            className={"dialog " + modal}
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-title"
          >
            <div className="title">
              <h2 id="modal-title">
                {
                  {
                    review: approved
                      ? "Approved in prototype"
                      : "Review changes",
                    capture: "Capture this moment",
                    saved: "Captures",
                    note: "Pin a note",
                    viewnote: "Pinned note",
                    person: "Choose recipient",
                    currency: "Currency",
                    wallet: "Pay from",
                    send: "Demo transfer",
                    scope: "Radius scope",
                    source: "Component details",
                    reset: "Start over?",
                    handoff: "Try an agent request",
                    help: "How to play",
                    state: "Preview state",
                    pr: "Draft PR preview",
                  }[modal]
                }
              </h2>
              <B i={X} label="Close" onClick={() => show("")} />
            </div>
            {["capture", "note"].includes(modal) && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  snap(modal);
                }}
              >
                <p>
                  {modal === "capture"
                    ? "Name this version to return to its design later."
                    : "On " +
                      parts[anchor.part].toLowerCase() +
                      " · Stored locally for the demo."}
                </p>
                <input
                  autoFocus
                  aria-label={modal === "capture" ? "Moment name" : "Your note"}
                  className="field"
                  placeholder={
                    modal === "capture"
                      ? "Name your moment"
                      : "What would you change here?"
                  }
                  value={text}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => write(e.target.value)}
                  maxLength={140}
                />
                <div className="foot">
                  <B onClick={() => show("")}>Cancel</B>
                  <button
                    type="submit"
                    className="b ink"
                    disabled={!text.trim()}
                  >
                    {modal === "capture" ? "Capture" : "Save pin"}
                  </button>
                </div>
              </form>
            )}
            {modal === "viewnote" && (
              <>
                <p>{parts[anchor.part]}</p>
                <h3>{anchor.text}</h3>
                <div className="foot">
                  <B
                    i={Trash2}
                    onClick={() => {
                      patch((a) => a.pins.splice(anchor.index, 1));
                      show("");
                    }}
                  >
                    Remove pin
                  </B>
                  <B className="ink" onClick={() => show("")}>
                    Done
                  </B>
                </div>
              </>
            )}
            {modal === "saved" && (
              <>
                <p>
                  {doc.captures.length
                    ? "Restoring a moment keeps the amount you entered."
                    : "Capture a design to bring it back here."}
                </p>
                {doc.captures.map((c, i) => (
                  <div className="item" key={i}>
                    <Camera size={17} />
                    <span>{c.name}</span>
                    <B className="soft" onClick={() => loadCap(c)}>
                      Restore
                    </B>
                  </div>
                ))}
                <div className="foot">
                  <B i={Camera} className="ink" onClick={() => open("capture")}>
                    Capture now
                  </B>
                </div>
              </>
            )}
            {modal === "state" &&
              ["Default", "Hover", "Pressed", "Focus", "Disabled"].map((k) => (
                <B
                  className="full"
                  key={k}
                  onClick={() => {
                    force(k);
                    show("");
                  }}
                >
                  {k}
                  {k === forced && ic(Check, 15)}
                </B>
              ))}
            {modal === "person" &&
              contacts.map((c, i) => (
                <B
                  key={i}
                  className="choice"
                  onClick={() => {
                    updateForm(fboard.id, { who: i });
                    show("");
                  }}
                >
                  <Photo who={i} />
                  {c[0]} {i === fboard.form.who && ic(Check)}
                </B>
              ))}
            {modal === "currency" &&
              Object.keys(usd).map((k) => (
                <B
                  key={k}
                  className="choice"
                  onClick={() => {
                    updateForm(fboard.id, { cur: k });
                    show("");
                  }}
                >
                  {usd[k][0]}　{k}
                  {k === fboard.form.cur && ic(Check)}
                </B>
              ))}
            {modal === "wallet" &&
              ["Personal", "Savings"].map((k, i) => (
                <B
                  key={k}
                  className="choice"
                  i={Wallet}
                  onClick={() => {
                    updateForm(fboard.id, { account: i });
                    show("");
                  }}
                >
                  {k} · {i ? "9416" : "4829"}
                  {i === fboard.form.account && ic(Check)}
                </B>
              ))}
            {modal === "send" && (
              <>
                <p>
                  Simulate sending{" "}
                  <b>{money(fboard.form.text, fboard.form.cur)}</b> to{" "}
                  {contacts[fboard.form.who][0]}. No money will move.
                </p>
                <div className="foot">
                  <B onClick={() => show("")}>Cancel</B>
                  <B
                    className="ink"
                    i={Play}
                    onClick={() => {
                      updateForm(fboard.id, { paid: true });
                      show("");
                      note("Demo complete · No money moved");
                    }}
                  >
                    Simulate
                  </B>
                </div>
              </>
            )}
            {modal === "scope" && (
              <>
                <p>
                  Choose what changes when you adjust the radius of the{" "}
                  {heading.toLowerCase()}.
                </p>
                <B
                  className="choice"
                  i={Square}
                  onClick={() => {
                    patch((a) => {
                      a.shared = false;
                    });
                    show("");
                  }}
                >
                  This component{!b.shared && ic(Check)}
                </B>
                <div className="tokeninfo">
                  <h3>Shared token · 3 parts</h3>
                  <code>--radius-control</code>
                  <p>
                    Changes the amount field, recipient and send button together
                    in this variant. Replaces individual radius edits when you
                    move the slider.
                  </p>
                </div>
                <div className="foot">
                  <B onClick={() => show("")}>Cancel</B>
                  <B
                    i={Link2}
                    className="ink"
                    onClick={() => {
                      patch((a) => {
                        a.shared = true;
                      });
                      show("");
                      note("Radius linked across 3 parts");
                    }}
                  >
                    Use shared token
                  </B>
                </div>
              </>
            )}
            {modal === "handoff" && (
              <>
                <p>
                  These sample requests open the editor with the right part and
                  controls selected. Your work stays in place.
                </p>
                {[
                  ["Layout", "person", "Let me rearrange the transfer form."],
                  ["Motion", "send", "I want to tune the feel of Send."],
                  ["Design", "wallet", "Let me restyle the balance card."],
                ].map(([t, k, prompt]) => (
                  <button
                    type="button"
                    className="brief"
                    key={t}
                    onClick={() => {
                      choose("edit");
                      focus(k);
                      setTab(t);
                      scale(1);
                      shift([0, 0]);
                      show("");
                    }}
                  >
                    <div>
                      {prompt}
                      <small>
                        {parts[k]} · {t}
                      </small>
                    </div>
                    {ic(ArrowRight)}
                  </button>
                ))}
                <p className="minor">
                  Simulated handoff · No agent is connected.
                </p>
              </>
            )}
            {modal === "help" && (
              <>
                <p>
                  Drag a block to change the reading order. Desktop uses columns
                  or a stack. Phone always stacks. Choose Style to round a
                  corner, or Interact to type and tap.
                </p>
                {[
                  ["Edit / Interact", "E / I"],
                  ["Move selected block", "Alt + ↑ / ↓"],
                  ["Pin a note", "L"],
                  ["Toggle theme", "T"],
                  ["Test press", "Space"],
                  ["Hold original", "O"],
                  ["Capture moment", "C"],
                  ["Duplicate", "⌘ D"],
                  ["Keep / Review", "K / R"],
                  ["Inspector", "["],
                  ["Recenter", "0"],
                ].map(([a, k]) => (
                  <div className="helpRow" key={k}>
                    {a}
                    <kbd>{k}</kbd>
                  </div>
                ))}
                <p>
                  Prototype · No payments, agent calls or GitHub writes.{" "}
                  {unsaved
                    ? "Storage unavailable."
                    : "Work stays in this browser."}
                </p>
              </>
            )}
            {modal === "source" && (
              <>
                <p>Local prototype · Matter / Send money</p>
                <p>
                  The fields are functional. The agent connection, payments and
                  publishing are simulated. Export the style changes to try them
                  elsewhere.
                </p>
                <pre>{sourceText(b) || "/* No edits */"}</pre>
                <div className="foot">
                  <B
                    i={Download}
                    className="ink"
                    onClick={() =>
                      download(
                        "transfer-card.json",
                        JSON.stringify(
                          {
                            version: 1,
                            component: "transfer-card",
                            changes: delta,
                            pins: b.pins,
                          },
                          null,
                          2,
                        ),
                      )
                    }
                  >
                    Export changes
                  </B>
                </div>
              </>
            )}
            {modal === "reset" && (
              <>
                <p>This clears your local variants, pins and captures.</p>
                <div className="foot">
                  <B onClick={() => show("")}>Cancel</B>
                  <B
                    className="ink"
                    onClick={() => {
                      const d = start();
                      past.current = [];
                      future.current = [];
                      apply(d, "quiet");
                      focus(startingPart);
                      choose("edit");
                      theme(false);
                      setTab(startingTab);
                      setDevice(null);
                      scale(1);
                      shift([0, 0]);
                      show("");
                    }}
                  >
                    Restart
                  </B>
                </div>
              </>
            )}
            {modal === "review" && (
              <>
                <div
                  className={
                    pageWidth === 390 ? "pair portrait-preview" : "pair"
                  }
                >
                  {[true, false].map((flag) => (
                    <div key={String(flag)}>
                      <Mini b={b} orig={flag} dark={dark} width={pageWidth} />
                      <strong>{flag ? "Original" : "Kept draft"}</strong>
                    </div>
                  ))}
                </div>
                <div className="diffhead">
                  <h3>
                    {delta.length} {delta.length === 1 ? "change" : "changes"}
                  </h3>
                  <B i={Code2} onClick={() => code(!showcode)}>
                    {showcode
                      ? "Summary"
                      : layoutChanged(b) || copyChanges(b).length
                        ? "View code"
                        : "View CSS"}
                  </B>
                </div>
                {showcode ? (
                  <>
                    <pre>{doc.kept?.source ?? sourceText(b)}</pre>
                    {cssText(b) && (
                      <B
                        i={Download}
                        onClick={() =>
                          download("transfer-card.css", cssText(doc.kept))
                        }
                      >
                        Download CSS
                      </B>
                    )}
                  </>
                ) : (
                  <div className="diff">
                    {delta.map((c) =>
                      c.deep ? (
                        <div className="diffrow" key={c.target + c.key}>
                          <span>
                            {c.part} · {c.label}
                          </span>
                          <b>{c.after}</b>
                        </div>
                      ) : c.key === "order" ? (
                        <div key="order" className="orderdiff">
                          <b>Reading order</b>
                          {[c.before, c.after].map((list, i) => (
                            <div key={i}>
                              <span>{i ? "Now" : "Was"}</span>
                              {list.map((k) => parts[k]).join(" → ")} → Send
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div key={c.target + c.key} className="diffrow">
                          <span>
                            {c.part} · {c.label || labels[c.key]}
                            {c.src && (
                              <small className="repeat-summary">
                                {c.id
                                  ? contacts[
                                      transfers.find((t) => t.id === c.id).who
                                    ][0]
                                  : "All " + transfers.length + " copies"}
                              </small>
                            )}
                          </span>
                          <div>
                            {units(c.before, c.key)} {ic(ArrowRight, 14)}{" "}
                            <b>{units(c.after, c.key)}</b>
                          </div>
                        </div>
                      ),
                    )}
                  </div>
                )}
                {!approved && (
                  <input
                    className="field"
                    value={why}
                    onChange={(e) => reason(e.target.value)}
                    placeholder="Why this version? (optional)"
                    aria-label="Reason"
                  />
                )}
                <p className="minor">
                  {approved
                    ? "Ready to preview a draft PR. No changes were published."
                    : "Saved locally. Approving this demo won’t change a repository."}
                </p>
                <div className="foot">
                  <B onClick={() => show("")}>Keep playing</B>
                  {approved ? (
                    <B
                      className="ink"
                      i={GitPullRequest}
                      onClick={() => show("pr")}
                    >
                      Open draft PR
                    </B>
                  ) : (
                    <B className="ink" i={Check} onClick={() => approve(true)}>
                      Approve
                    </B>
                  )}
                </div>
              </>
            )}
            {modal === "pr" && (
              <>
                <p>Simulation only · No GitHub request was made.</p>
                <h3>Update transfer screen</h3>
                {why && <p>{why}</p>}
                <pre>{sourceText(b)}</pre>
                <div className="foot">
                  <B onClick={() => show("")}>Done</B>
                  <B
                    i={Download}
                    className="ink"
                    onClick={() =>
                      download(
                        layoutChanged(b)
                          ? "transfer-layout.txt"
                          : "transfer-card.css",
                        sourceText(b),
                      )
                    }
                  >
                    {layoutChanged(b) ? "Download changes" : "Download CSS"}
                  </B>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("app")).render(<App />);
