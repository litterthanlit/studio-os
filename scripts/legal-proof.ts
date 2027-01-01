/**
 * /privacy, /terms and /project-data: open without signing in, link to each other, point at
 * sections that exist, and have no blanks left. The blanks live in lib/legal.ts.
 */
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Privacy from "../app/privacy/page";
import ProjectData from "../app/project-data/page";
import Terms from "../app/terms/page";
import { legalFacts, type LegalFact } from "../lib/legal";
import { proxy } from "../proxy";

const pages = Object.fromEntries(
  Object.entries({ "/privacy": Privacy, "/terms": Terms, "/project-data": ProjectData })
    .map(([path, page]) => [path, renderToStaticMarkup(createElement(page))]),
);

async function main() {
  Object.assign(process.env, { NODE_ENV: "production", STUDIO_OS_REQUIRE_AUTH: "true" });
  const visit = (path: string) => proxy(new NextRequest(`https://studio-os.io${path}`));
  assert.ok((await visit("/home")).headers.get("location"), "a private page asks for sign-in");

  for (const [path, html] of Object.entries(pages)) {
    assert.equal((await visit(path)).headers.get("location"), null, `${path} opens without signing in`);
    for (const other of Object.keys(pages)) assert.ok(html.includes(`href="${other}"`), `${path} links to ${other}`);
    for (const [, page, id] of html.matchAll(/href="([^"#]*)#([^"]+)"/g)) {
      assert.ok(pages[page || path]?.includes(`id="${id}"`), `${path} links to a missing section, ${page}#${id}`);
    }
    assert.doesNotMatch(html, /Pinterest|Are\.na/, `${path} names a service Studio no longer offers`);
  }

  const blanks = Object.values<LegalFact>(legalFacts).filter((fact) => !fact.value?.trim());
  assert.equal(blanks.length, 0, `Fill these in lib/legal.ts before publishing: ${blanks.map((fact) => fact.label).join("; ")}`);
  console.log("legal pages OK");
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
