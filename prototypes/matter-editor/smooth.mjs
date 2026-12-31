import React from "react";

export const reduced = () =>
  matchMedia("(prefers-reduced-motion: reduce)").matches;
const settle = "cubic-bezier(0.22, 1, 0.36, 1)";
const same = (a, b) => Object.keys(b).every((k) => a[k] === b[k]);

// Offsets ignore transforms, so a box stays correct while its part is still
// sliding into place or the canvas is mid-zoom.
export function boxWithin(el, root) {
  const box = { x: 0, y: 0, w: el.offsetWidth, h: el.offsetHeight };
  for (let node = el; node && node !== root; node = node.offsetParent) {
    box.x += node.offsetLeft;
    box.y += node.offsetTop;
    if (node !== el) {
      box.x += node.clientLeft;
      box.y += node.clientTop;
    }
  }
  return box;
}

// Callbacks with a fixed identity that always run the latest closure.
export function useStable(handlers) {
  const latest = React.useRef(handlers);
  React.useLayoutEffect(() => {
    latest.current = handlers;
  });
  const [stable] = React.useState(() =>
    Object.fromEntries(
      Object.keys(handlers).map((k) => [
        k,
        (...args) => latest.current[k](...args),
      ]),
    ),
  );
  return stable;
}

// While the hand is moving, hand out a new value a few times a second and let
// React fit that work between frames. At rest, always return the current one.
export function useTrailing(value, moving) {
  const [held, setHeld] = React.useState(value);
  const due = React.useRef(0);
  React.useEffect(() => {
    if (Object.is(held, value)) return;
    const wait = moving ? Math.max(0, due.current - performance.now()) : 0;
    const id = setTimeout(() => {
      due.current = performance.now() + 120;
      React.startTransition(() => setHeld(value));
    }, wait);
    return () => clearTimeout(id);
  }, [value, held, moving]);
  return moving ? held : value;
}

// Follow the target directly for anything the hand is driving. Ease toward it
// only when `step` changes, such as a fit, a zoom button or closing the panel.
export function useGlide(target, step) {
  const [, tick] = React.useReducer((n) => n + 1, 0);
  const [run] = React.useState(() => ({ now: target, goal: target, step }));
  React.useLayoutEffect(() => {
    if (run.step === step && same(run.goal, target)) return;
    // Until the page says how tall it is, its place is a guess. The first real one is not a move.
    const ease = run.step !== null && run.step !== step && !reduced();
    // This render drew where it was. Without motion, nothing else would draw where it is now.
    const behind = run.step !== step || !!run.frame;
    cancelAnimationFrame(run.frame);
    Object.assign(run, { step, goal: target, frame: 0 });
    if (!ease) {
      run.now = target;
      if (behind) tick();
      return;
    }
    const from = run.now;
    let began;
    const draw = (time) => {
      began ??= time;
      const p = Math.min(1, (time - began) / 280);
      const t = 1 - (1 - p) ** 4;
      run.now =
        p === 1
          ? target
          : Object.fromEntries(
              Object.keys(target).map((k) => [
                k,
                from[k] + (target[k] - from[k]) * t,
              ]),
            );
      run.frame = p === 1 ? 0 : requestAnimationFrame(draw);
      tick();
    };
    run.frame = requestAnimationFrame(draw);
  });
  React.useEffect(() => () => cancelAnimationFrame(run.frame), [run]);
  return run.step !== step || run.frame ? run.now : target;
}

// Slide keyed children from where they were to where a new order puts them.
// A second move picks up from the position on screen, not from the slot.
export function useReorder(root, attr, order) {
  const memo = React.useRef({ at: new Map(), going: new Map() });
  React.useLayoutEffect(() => {
    const seen = memo.current;
    if (!root.current || order === undefined) {
      seen.order = undefined;
      return;
    }
    const moved = seen.order !== undefined && seen.order !== order;
    seen.order = order;
    for (const el of root.current.querySelectorAll("[" + attr + "]")) {
      const key = el.getAttribute(attr);
      const at = boxWithin(el, root.current);
      const before = seen.at.get(key);
      seen.at.set(key, at);
      if (!moved || !before || reduced()) continue;
      const last = seen.going.get(key);
      const left = 1 - (last?.run.effect.getComputedTiming().progress ?? 1);
      const x = before.x - at.x + (last?.x ?? 0) * left;
      const y = before.y - at.y + (last?.y ?? 0) * left;
      last?.run.cancel();
      if (!x && !y) continue;
      const run = el.animate(
        [{ translate: x + "px " + y + "px" }, { translate: "0 0" }],
        { duration: 280, easing: settle },
      );
      seen.going.set(key, { run, x, y });
    }
  });
}

// Move an absolutely positioned frame between selections. Size changes on the
// same selection are left alone, so the frame never trails a drag.
export function useSelectionGlide(ref, key) {
  const memo = React.useRef({});
  React.useLayoutEffect(() => {
    const seen = memo.current;
    const el = ref.current;
    if (!el) {
      seen.key = null;
      return;
    }
    const names = ["left", "top", "width", "height"];
    const to = Object.fromEntries(names.map((k) => [k, el.style[k]]));
    if (seen.key && seen.key !== key && !reduced()) {
      const css = seen.run?.playState === "running" && getComputedStyle(el);
      const from = css
        ? Object.fromEntries(names.map((k) => [k, css[k]]))
        : seen.to;
      seen.run?.cancel();
      seen.run = el.animate([from, to], { duration: 280, easing: settle });
    }
    seen.key = key;
    seen.to = to;
  });
}

// Report an element's height, and ease it when `key` swaps its contents.
export function useSmoothHeight(ref, key, enabled) {
  const [height, setHeight] = React.useState(0);
  const memo = React.useRef({});
  React.useLayoutEffect(() => {
    const seen = memo.current;
    const el = ref.current;
    if (!el || !enabled) {
      seen.height = 0;
      return;
    }
    const from = seen.height;
    seen.run?.cancel();
    const to = el.offsetHeight;
    if (from && Math.abs(from - to) > 1 && !reduced())
      seen.run = el.animate([{ height: from + "px" }, { height: to + "px" }], {
        duration: 260,
        easing: settle,
      });
    const watch = new ResizeObserver(() => {
      seen.height = el.offsetHeight;
      setHeight(seen.height);
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref, key, enabled]);
  return height;
}

/** Escape in one of Studio's own fields. The field writes its old value and leaves, which would count as an edit,
 *  so nothing is written until `cancel` has taken back what was typed. */
export function useEscape(cancel) {
  const leaving = React.useRef(false);
  const escape = (e) => {
    // A color picker is drawn outside the panel, and React still passes its keys on.
    if (e.key !== "Escape" || !e.currentTarget.contains(e.target) || !e.target.matches("input,textarea")) return;
    leaving.current = true;
    setTimeout(() => {
      leaving.current = false;
      cancel();
    });
  };
  return [leaving, escape];
}
