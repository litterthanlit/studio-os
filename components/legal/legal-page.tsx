import type { ReactNode } from "react";
import Link from "next/link";
import { legalFacts, type LegalFact } from "@/lib/legal";

const PAGES = [
  ["/project-data", "Your project data"],
  ["/privacy", "Privacy"],
  ["/terms", "Terms"],
] as const;

export type LegalPath = (typeof PAGES)[number][0];
export type LegalSection = { id: string; title: string; body: ReactNode };

// globals.css dims every paragraph. Long reading text keeps the full text color.
const text = "space-y-3 [&_p]:text-text-primary";
const navLink = "shell-focus inline-flex min-h-11 items-center rounded-panel underline-offset-4 hover:underline";
export const inlineLink = "shell-focus rounded-md underline underline-offset-4";
export const list = "list-disc space-y-2 pl-5";

export function Fact({ name }: { name: keyof typeof legalFacts }) {
  const fact: LegalFact = legalFacts[name];
  if (fact.value) return <>{fact.value}</>;
  return <mark data-blank={name} className="rounded-sm bg-accent-light px-1 text-text-primary">[{fact.label}]</mark>;
}

export function ContactEmail() {
  const email: LegalFact = legalFacts.email;
  return email.value ? <a href={`mailto:${email.value}`} className={inlineLink}>{email.value}</a> : <Fact name="email" />;
}

export function LegalPage({ path, title, intro, sections, dated = false }: {
  path: LegalPath;
  title: string;
  intro: ReactNode;
  sections: LegalSection[];
  dated?: boolean;
}) {
  const contents = (
    <ol>
      {sections.map(({ id, title: name }) => (
        <li key={id}>
          <a href={`#${id}`} className={`${navLink} leading-snug lg:min-h-8`}>{name}</a>
        </li>
      ))}
    </ol>
  );

  return (
    <div data-surface="shell" className="min-h-dvh bg-bg-primary px-6 text-text-primary print:bg-white">
      <header className="mx-auto flex max-w-[960px] flex-wrap items-center justify-between gap-x-8 py-4 text-[14px] print:hidden">
        <Link href="/" className={`${navLink} font-medium`}>Studio OS</Link>
        <nav aria-label="Policies">
          <ul className="flex flex-wrap gap-x-6">
            {PAGES.map(([href, name]) => (
              <li key={href}>
                <Link href={href} aria-current={href === path ? "page" : undefined} className={`${navLink} text-text-secondary aria-[current=page]:font-medium aria-[current=page]:text-text-primary`}>{name}</Link>
              </li>
            ))}
          </ul>
        </nav>
      </header>

      <div className="mx-auto max-w-[960px] pb-24 pt-10 lg:grid lg:grid-cols-[minmax(0,620px)_220px] lg:justify-between lg:gap-x-16 lg:pt-20 print:block print:py-0">
        <main className="text-[16px] leading-relaxed">
          <h1 className="text-[28px] font-medium leading-tight tracking-tight">{title}</h1>
          {dated && <p className="mt-2 text-[14px] text-text-secondary">In effect from <Fact name="effectiveDate" /></p>}
          <div className={`mt-6 ${text}`}>{intro}</div>

          <details className="mt-6 border-y border-border-primary text-[15px] lg:hidden print:hidden">
            <summary className="shell-focus min-h-11 cursor-pointer rounded-panel py-2.5 font-medium">On this page</summary>
            <nav aria-label="On this page" className="pb-3">{contents}</nav>
          </details>

          {sections.map(({ id, title: name, body }) => (
            <section key={id} id={id} aria-labelledby={`${id}-title`} className="mt-12 scroll-mt-6">
              <h2 id={`${id}-title`} className="mb-3 text-[19px] font-semibold leading-snug tracking-tight">{name}</h2>
              <div className={text}>{body}</div>
            </section>
          ))}
        </main>

        <aside className="hidden lg:block print:hidden">
          <nav aria-label="On this page" className="sticky top-8 text-[14px] text-text-secondary">
            <p className="mb-2 font-medium text-text-primary">On this page</p>
            {contents}
          </nav>
        </aside>
      </div>
    </div>
  );
}
