// “What else changes?” Every other place a shared part shows, before and after, while the hand is still on the slider.
import React, { useEffect as effect, useRef as ref, useState as state } from "react";
import { Check, Eye, TriangleAlert } from "lucide-react";
import { differences, sentence } from "../../lib/editor/differences";
import { checkPlace, SCAN_LIMIT, written } from "../../lib/editor/check";
import { keyOf } from "../../lib/editor/reach";
import { B, ic } from "./controls";

/** Pages held live at a time. Each place is two running copies of a screen. */
const LIVE = 4;
const NONE = [];
const CHECKING = { checking: true, places: NONE, clear: NONE, of: NONE, parts: NONE };
const plural = (n, one) => n + " " + one + (n === 1 ? "" : "s");
const list = (all) => (all.length < 2 ? (all[0] ?? "") : all.slice(0, -1).join(", ") + " and " + all.at(-1));
const isUseId = (id) => /#[^.]+\.[A-Z]/.test(id);
const requested = (places) => places.slice(0, 12).filter((p) => p.draw);
const limit = "Studio only draws the first 12 places.";
const targets = (reach) => JSON.stringify(reach.places.map((p) => p.draw && [p.draw.file, p.draw.name]));

/**
 * Where these parts also show, and the pages to show it with. The code is read when the parts or the code change, and
 * a page is built once for as long as the code stays the same, so nothing is built during a drag.
 */
export function useReach(host, html, source, parts) {
  const [answer, setAnswer] = state(null);
  const [attempt, retry] = state(0);
  const [, refresh] = state(0);
  const [drawing, setDrawing] = state(false);
  const [asked, ask] = state(null);
  // Two revisions can draw identical HTML while their other screens differ.
  const page = React.useMemo(() => ({ pages: {}, pending: new Map(), reach: new Map() }), [host, html, source]);
  const needsConsent = React.useCallback((it) =>
    host.drawAsked && (asked?.page !== page || asked.targets !== targets(it)), [host, page, asked]);
  const key = [...parts].sort().join("\n");
  const drawn = React.useCallback(async (places) => {
    const { pages, pending } = page;
    const entries = [...new Map(places.filter((p) => p.draw && !pages[keyOf(p.draw)]).map((p) => [keyOf(p.draw), p.draw])).values()];
    // The inspector and Keep share each baseline build, even before it finishes.
    const need = entries.filter((entry) => !pending.has(keyOf(entry)));
    if (need.length) {
      const request = host.draw(need.map(({ file, name }) => ({ file, name }))).then((made) => {
        need.forEach((entry, i) => (pages[keyOf(entry)] = made[i] ?? { ok: false, why: "Studio only draws the first " + made.length + " places here." }));
      }).finally(() => need.forEach((entry) => pending.delete(keyOf(entry))));
      need.forEach((entry) => pending.set(keyOf(entry), request));
    }
    await Promise.all(entries.map((entry) => pending.get(keyOf(entry))));
    refresh((n) => n + 1);
    return pages;
  }, [host, page]);
  const reachOf = React.useCallback(async (ids) => {
    const key = [...ids].sort().join("\n");
    if (!page.reach.has(key)) page.reach.set(key, host.reach(ids));
    const request = page.reach.get(key);
    try {
      const reach = await request;
      // Keep can retry a check that failed while reopening the page. That
      // result also belongs in the inspector, but only for the same parts.
      setAnswer((old) => old?.page === page && old.key === key && old.reach.failed ? { ...old, reach } : old);
      return reach;
    } catch (error) {
      if (page.reach.get(key) === request) page.reach.delete(key);
      throw error;
    }
  }, [host, page]);
  effect(() => {
    if (!host.reach || !key) return setAnswer(null);
    let here = true;
    const failed = (error) => here && setAnswer({ page, key, reach: {
      ...CHECKING, checking: false, failed: error.message || "Studio couldn’t check the other screens. Try again.",
    } });
    reachOf(key.split("\n")).then(async (it) => {
      if (!here) return;
      setAnswer({ page, key, reach: it });
      if (!host.draw || needsConsent(it) || !it.places.length) return;
      setDrawing(true);
      await drawn(it.places.slice(0, 12)).finally(() => here && setDrawing(false));
    }).catch(failed);
    return () => {
      here = false;
      setDrawing(false);
    };
  }, [host, page, key, needsConsent, drawn, reachOf, attempt]);
  const current = answer?.page === page && answer.key === key;
  const reach = !host.reach || !key ? null : current ? answer.reach : CHECKING;
  const checkAgain = () => {
    setAnswer(null);
    retry((n) => n + 1);
  };
  const show = (it) => {
    // A failed build (including one beyond the batch limit) only counts
    // for this attempt. Retry on a fresh request, never during a drag.
    for (const { draw } of requested(it.places)) {
      const key = keyOf(draw);
      if (page.pages[key]?.ok === false) delete page.pages[key];
    }
    ask({ page, targets: targets(it) });
  };
  return { reach, pages: page.pages, drawing, draw: drawn, reachOf, checkAgain, show, needsConsent, waits: reach && needsConsent(reach), cost: host.drawAsked };
}

/** One part of another screen, close up. The whole screen runs behind it, so it is that screen and not a copy of the part. */
function Crop({ Live, html, shown, width, theme, title, part, line, empty }) {
  const holder = ref(null);
  const own = ref(null);
  const at = line ?? own;
  const [room, setRoom] = state(280);
  const [box, setBox] = state(null);
  const [gone, setGone] = state(false);
  effect(() => {
    const watch = new ResizeObserver(([it]) => setRoom(it.contentRect.width));
    watch.observe(holder.current);
    return () => watch.disconnect();
  }, []);
  effect(() => at.current?.send({ type: "select", spot: { part, copy: 0 }, state: null }), [part, html, at]);
  const pad = 18;
  const scale = box ? Math.min(1, room / (box.w + pad * 2)) : 1;
  const tall = box ? Math.min(168, (box.h + pad * 2) * scale) : 84;
  return (
    <div ref={holder} className="else-crop" style={{ height: gone ? undefined : tall }}>
      {gone && <p>{empty}</p>}
      <div
        style={{
          visibility: box && !gone ? undefined : "hidden",
          transformOrigin: "0 0",
          transform: box && `translate(${(room - box.w * scale) / 2 - box.x * scale}px, ${pad * scale - box.y * scale}px) scale(${scale})`,
        }}
      >
        <Live
          html={html}
          shown={shown}
          width={width}
          theme={theme}
          title={title}
          line={at}
          inert
          hear={(m) => {
            if (m.type === "selected") {
              const found = m.boxes.find((b) => b.w && b.h);
              setGone(!found);
              if (found) setBox(found);
            } else if (m.type === "gone") setGone(true);
          }}
        />
      </div>
    </div>
  );
}

function PlaceCard({ Live, place, page, shown, width, theme, part, dragging, tell }) {
  const line = ref(null);
  const [said, say] = state(null);
  effect(() => {
    if (!page?.ok) return;
    let here = true;
    const look = setTimeout(async () => {
      const [was, now] = [await line.current?.scan(NONE), await line.current?.scan(shown)];
      if (here && was?.marks.length && now?.marks.length)
        say({ shown, found: was.more || now.more ? null : differences(was.marks, now.marks) });
      // Someone who is still typing or holding a slider gets the answer once they pause.
    }, dragging ? 400 : 60);
    return () => {
      here = false;
      clearTimeout(look);
    };
  }, [shown, dragging, page]);
  // An answer about an earlier edit says nothing about this one.
  const result = said?.shown === shown ? said : null;
  const says = result?.found;
  const changes = !!says?.length;
  effect(() => tell(place.id, says && changes), [changes, !says, place.id, tell]);
  const target = place.uses.find((u) => u.part === part)?.part ?? place.uses[0]?.part ?? part;
  const crop = { Live, width, theme, part: target };
  return (
    <article className="else-place">
      <div className="else-name">
        <h4>{place.title}</h4>
        {place.route && place.route !== "/" && <code>{place.route}</code>}
      </div>
      {!page ? (
        <p>Building it from your code…</p>
      ) : !page.ok ? (
        <p>{page.why}</p>
      ) : (
        <>
          {place.draw.because && <p>This is {place.draw.title}, the piece that changes. {place.draw.because}</p>}
          <figure>
            <figcaption>Before. Your saved code</figcaption>
            <Crop {...crop} html={page.html} shown={NONE} title={place.title + ", before"} empty="It isn’t on screen when this opens." />
          </figure>
          <figure hidden={!shown.length}>
            <figcaption>After. Your edit, not saved yet</figcaption>
            <Crop {...crop} html={page.html} shown={shown} line={line} title={place.title + ", after"} empty="It isn’t on screen when this opens." />
          </figure>
          {!!shown.length && result && <p className={changes ? "else-says on" : "else-says"}>{says ? sentence(says, shown.map((it) => it.part)) : SCAN_LIMIT}</p>}
        </>
      )}
    </article>
  );
}

/** Under the sliders, for the part that is selected. */
export function WhatElse({ Live, reach: { reach, pages, waits, cost, show, drawing, checkAgain }, part, copies, title, shown, width, theme, dragging, canDraw, style }) {
  // The list closes again when it is about something else.
  const [opened, open] = state(null);
  const more = opened === reach;
  const [changing, setChanging] = state({});
  const tell = React.useCallback((id, on) => setChanging((now) => (now[id] === on ? now : { ...now, [id]: on })), []);
  const { places, clear, of } = reach;
  const available = requested(places);
  const drawable = available.filter((p) => pages[keyOf(p.draw)]?.ok !== false);
  const not = places.filter((p) => !drawable.includes(p));
  const visible = more ? drawable.slice(0, 12) : drawable.slice(0, LIVE);
  const here = isUseId(part);
  const names = of.filter((n) => n !== title);
  const moving = visible.filter((p) => changing[p.id]).length;
  const settled = canDraw && !waits && shown.length > 0 && visible.length > 0 && visible.every((p) => changing[p.id] != null);
  return (
    <section className={style ? "else beside" : "else"} style={style} aria-labelledby="what-else">
      <h3 id="what-else">What else changes?</h3>
      {reach.checking ? (
        <p role="status">Checking where else this appears…</p>
      ) : reach.failed ? (
        <>
          <p role="status">{reach.failed}</p>
          <B className="soft full" onClick={checkAgain}>Check again</B>
        </>
      ) : !places.length ? (
        <p>{copies > 1 ? `Edits apply to all ${copies} copies on this screen. ` : "Nothing. "}
          Only {title} uses this{clear.length ? ", so " + (clear.length > 3 ? "the other " + clear.length + " screens stay" : list(clear.map((c) => c.title)) + (clear.length > 1 ? " stay" : " stays")) + " as " + (clear.length > 1 ? "they are" : "it is") : ""}.</p>
      ) : (
        <p role="status">
          {list(names) || title} {names.length > 1 ? "are" : "is"} also in {plural(places.length, "other place")}.{" "}
          {settled && visible.length < places.length && "Studio checked " + plural(visible.length, "place") + ". "}
          {!settled ? "" : moving ? (moving === places.length ? (moving === 1 ? "It changes too." : "All of them change too.") : plural(moving, "place") + (moving === 1 ? " changes" : " change") + " too.") : visible.length === 1 ? "It stays as it is." : here ? "None of them change." : "None of them change so far."}
        </p>
      )}
      {canDraw && !drawing && (waits ? available.length > 0 : drawable.length < available.length) && (
        <>
          <B className="soft full" i={Eye} onClick={() => show(reach)}>{waits ? "Show before and after" : "Retry unchecked previews"}</B>
          {cost && <p>{cost} Keep may use another run per screen to check your change.</p>}
        </>
      )}
      {!waits && canDraw && visible.map((p) => (
        <PlaceCard key={p.id} {...{ Live, shown, width, theme, part, dragging, tell }} place={p} page={pages[keyOf(p.draw)]} />
      ))}
      {!waits && canDraw && !more && drawable.length > visible.length && (
        <B className="soft full" onClick={() => open(reach)}>Show {drawable.length - visible.length} more</B>
      )}
      {(waits || !canDraw) && !!drawable.length && (
        <ul>{drawable.map((p) => <li key={p.id}>{p.title} {p.route && <code>{p.route}</code>}</li>)}</ul>
      )}
      {drawing && <span className="else-hidden" role="status">Building other places</span>}
      {!!not.length && (
        <div className="else-not">
          <h4>{ic(TriangleAlert, 15)} Not checked</h4>
          {not.map((p) => <p key={p.id}><b>{p.title}.</b> {p.why ?? (p.draw && pages[keyOf(p.draw)]?.why) ?? limit}</p>)}
        </div>
      )}
      {!!places.length && !!clear.length && (
        <p className="else-clear">{clear.length > 4 ? plural(clear.length, "other screen") + " never" : list(clear.map((c) => c.title)) + (clear.length > 1 ? " never" : " never")} use{clear.length > 1 ? "" : "s"} it. That comes from your code, not from a picture.</p>
      )}
    </section>
  );
}

/** Builds every place with the kept change in it, and compares each with what was on screen. One at a time, so a screen shows up as soon as it is checked. */
export async function checkPlaces({ host, doc, title, at, change, unresolved, before, reach, pages, width, tell, previous }) {
  const parts = reach.parts;
  const shown = written(doc, unresolved);
  const rows = [
    { id: "here", title, at, here: true, before, after: change.html, width },
    ...reach.places.map((place, i) => {
      // A retry only reuses rows from this same ordered set and change.
      const last = previous?.[i + 1];
      if (last && !last.retry) return last;
      const was = place.draw && pages[keyOf(place.draw)];
      const why = place.why ?? (was?.ok ? undefined : (was?.why ?? limit));
      return { id: place.id, title: place.title, route: place.route, place, before: was?.html, width,
        ...(why ? { state: "unchecked", words: why, retry: i < 12 && !!place.draw && !place.why } : {}) };
    }),
  ];
  tell([...rows]);
  const open = rows.filter((r) => !r.here && !r.state);
  if (open.length) {
    const entries = [...new Map(open.map((r) => [keyOf(r.place.draw), r.place.draw])).values()];
    const made = await host.draw(entries.map(({ file, name }) => ({ file, name })), change.id);
    for (const row of open) {
      const it = made[entries.findIndex((e) => keyOf(e) === keyOf(row.place.draw))];
      if (it?.ok) row.after = it.html;
      else Object.assign(row, { state: "unchecked", words: it?.why || "This screen needs a separate preview.", retry: true });
    }
  }
  for (const row of rows) {
    if (!row.state) Object.assign(row, row.before && row.after ? await checkPlace({ before: row.before, after: row.after, at: row.at, here: row.here, shown, parts, width, later: host.later }) : { state: "unchecked", words: "Studio couldn’t build it." });
    tell(rows.map((r) => ({ ...r })));
  }
  return rows;
}

/** The files again, after they were written or put back. Every place has to look like the version it is meant to be. */
export async function recheck({ host, rows, html, want }) {
  let uncheckedHere = rows.find(r => r.here && r.state === "unchecked")?.words;
  const open = rows.filter((r) => r[want] && r.state !== "unchecked");
  const others = open.filter((r) => !r.here);
  const made = others.length ? await host.draw(others.map((r) => ({ file: r.place.draw.file, name: r.place.draw.name }))) : NONE;
  const wrong = [];
  let count = 0;
  for (const row of open) {
    const now = row.here ? { ok: true, html } : made[others.indexOf(row)];
    if (!now?.ok) continue;
    const said = await checkPlace({ before: row[want], after: now.html, at: row.at, width: row.width, recheck: true, later: host.later });
    if (said.state === "unchecked") {
      if (row.here) uncheckedHere = said.words;
      continue;
    }
    count++;
    if (said.state !== "same") wrong.push(row.title);
  }
  return { count, wrong, uncheckedHere };
}

const MARK = { changes: Check, same: Check, differs: TriangleAlert, unchecked: TriangleAlert };

/** In the review: every place, what happens there and how sure Studio is. */
export function PlacesReview({ Live, rows, width, theme, check, cost }) {
  if (!rows) return null;
  const others = rows.filter((r) => !r.here);
  const here = rows.find((r) => r.here);
  const single = here.repeated && !Object.keys(here.repeated).length;
  const group = (states) => others.filter((r) => states.includes(r.state));
  const row = (r) => (
    <li key={r.id} data-state={r.state ?? "waiting"}>
      <div className="else-name">
        <span aria-hidden="true">{r.state && ic(MARK[r.state], 16)}</span>
        <h4>{r.title}</h4>
        {r.route && r.route !== "/" && <code>{r.route}</code>}
      </div>
      <p>{r.words ?? "Checking…"}</p>
      {r.after && r.before && r.state !== "same" && r.state !== "unchecked" && (
        <div className="else-two">
          {[["Before. Your saved code", r.before], ["After. Built from the changed code", r.after]].map(([label, html]) => (
            <figure key={label}>
              <figcaption>{label}</figcaption>
              <Crop Live={Live} html={html} shown={NONE} width={width} theme={theme} part={r.place.uses[0]?.part} title={r.title + ". " + label} empty="It isn’t on screen when this opens." />
            </figure>
          ))}
        </div>
      )}
    </li>
  );
  const part = (title, found) => !!found.length && (
    <>
      <h4 className="else-group">{title}</h4>
      <ul>{found.map(row)}</ul>
    </>
  );
  return (
    <section className="else else-review" aria-labelledby="what-else-review" aria-busy={rows.some((r) => !r.state)}>
      <h3 id="what-else-review">What else changes?</h3>
      {here.state === "differs" && <p className="else-wrong">{ic(TriangleAlert, 16)} On this screen: {here.words}</p>}
      {!others.length && <p role="status">{!here.state ? "Checking where else this appears…" :
        single ? "Nothing else in your app uses this." : "No other pages or components use this."}</p>}
      {part("Checking", others.filter((r) => !r.state))}
      {part("Doesn’t match your edit", group(["differs"]))}
      {part("Changes too", group(["changes"]))}
      {part("Stays as it is", group(["same"]))}
      {part("Not checked", rows.filter((r) => r.state === "unchecked"))}
      {check && (
        <>
          <B className="soft full" i={Eye} onClick={check}>{rows.some(r => r.retry) ? "Retry unchecked previews" : "Check these places"}</B>
          <p className="minor">Studio may build two previews per screen, before and after. {cost}</p>
        </>
      )}
      {rows.some((r) => r.state && r.state !== "unchecked") && <p className="minor">Compared at {width} px wide, just after each screen opens.</p>}
    </section>
  );
}
