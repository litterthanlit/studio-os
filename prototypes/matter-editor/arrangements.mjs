import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
const baseUrl = `http://127.0.0.1:${Number(process.env.PORT || 3172)}/`;
(async () => {
  const b = await (process.argv[2] === "webkit" ? webkit : chromium).launch({
    executablePath: (process.argv[2] === "webkit"
      ? webkit
      : chromium
    ).executablePath(),
  });
  try {
    const p = await b.newPage({ viewport: { width: 1380, height: 910 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(baseUrl + "?intent=layout&focus=person");
    await p.waitForSelector(".object .chosen");
    await p.evaluate(() => document.fonts.ready);
    const count = await p.evaluate(async () => {
      const order = ["wallet", "activity", "amount", "person"];
      const perms = (a) =>
        a.length === 1
          ? [a]
          : a.flatMap((k) =>
              perms(a.filter((x) => x !== k)).map((row) => [k, ...row]),
            );
      const settle = () => new Promise((r) => setTimeout(r, 0));
      const reorder = async (target) => {
        for (let i = 0; i < 4; i++) {
          const key = target[i];
          const list = () =>
            Array.from(document.querySelectorAll(".layers [data-layer]")).map(
              (a) => a.dataset.layer,
            );
          if (list()[i] === key) continue;
          document.querySelector("[data-layer=" + key + "] button").click();
          await settle();
          let n = list().indexOf(key) - i;
          while (n-- > 0) {
            document.querySelector(".nudge button").click();
            await settle();
          }
        }
      };
      let count = 0;
      for (const keys of perms(order)) {
        await reorder(keys);
        const want = [...keys, "send"].join(",");
        for (const root of document.querySelectorAll(".probes .transfer")) {
          const els = Array.from(root.querySelectorAll(".flow .part"));
          const actual = els.map((e) => e.dataset.k).join(",");
          if (actual !== want)
            throw Error("wrong order " + want + " vs " + actual);
          const box = root.getBoundingClientRect();
          for (const [index, el] of els.entries()) {
            const p = el.getBoundingClientRect();
            if (
              p.width < 44 ||
              p.height < 44 ||
              p.left < box.left ||
              p.right > box.right ||
              p.top < box.top ||
              p.bottom > box.bottom ||
              el.scrollWidth > el.clientWidth + 1 ||
              el.scrollHeight > el.clientHeight + 1
            )
              throw Error(
                actual + " overflows " + el.dataset.k + " on " + box.width,
              );
            for (const other of els.slice(0, index)) {
              const q = other.getBoundingClientRect();
              if (
                p.left < q.right &&
                q.left < p.right &&
                p.top < q.bottom &&
                q.top < p.bottom
              )
                throw Error("blocks overlap " + actual);
            }
          }
          if (root.querySelector("input").value !== "250.00")
            throw Error("amount lost " + actual);
          if (document.querySelector(".rail-fit.issue"))
            throw Error("unexpected warning " + actual);
          count++;
        }
      }
      return count;
    });
    assert.equal(count, 48);
    assert.deepEqual(errors, []);
    console.log(
      b.browserType().name(),
      b.version(),
      count + " screen layouts passed for 24 reading orders, 390/816 px.",
    );
  } finally {
    await b.close();
  }
})();
