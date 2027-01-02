import type { Metadata } from "next";
import Link from "next/link";
import { reportDays } from "@/lib/feedback";

const title = "What Studio reads, runs and stores";
export const metadata: Metadata = { title };
const link = "shell-focus inline-flex min-h-11 items-center rounded-panel underline underline-offset-4";

export default function ProjectData() {
  return <main className="min-h-dvh bg-bg-primary px-6 py-10 text-text-primary">
    <article className="mx-auto max-w-[620px] space-y-6 text-[16px] leading-relaxed">
      <Link href="/home" className={link}>Back to projects</Link>
      <h1 className="text-[28px] font-medium leading-tight tracking-tight">{title}</h1>
      <section>
        <h2 className="mb-1 font-semibold">When you import</h2>
        <p>Studio lists the repositories you allow on GitHub. It reads the selected app’s files to find pages, components and styles. Public page pictures are taken signed out. Private pages may show a sign-in screen.</p>
      </section>
      <section>
        <h2 className="mb-1 font-semibold">Before your app runs</h2>
        <p>Studio asks for permission. Check the files and commands, and remove secrets first. Studio installs packages, then blocks network access before building your app in an isolated copy. The preview has no access to your app’s signed-in session.</p>
        <p className="mt-2">In the editor, your permission covers the project until the commands it runs, the scripts they use, or the folders and files copied along change. Other commits run without asking, including changes to Tailwind and PostCSS settings. Play asks again for a changed version or build plan.</p>
      </section>
      <section>
        <h2 className="mb-1 font-semibold">While you edit</h2>
        <p>Studio saves your canvas, images, preview, source needed for editing and draft changes with your project. Connected agents can read the code and edits you share. Keep checks a copy and shows the code change. Your GitHub repository stays unchanged.</p>
        <p className="mt-2">When image analysis is enabled, Studio can send canvas images, including page pictures, to AI providers to identify colors, fonts and tags automatically.</p>
        <p className="mt-2">Signing out erases projects saved only in this browser, including starter canvas edits. It also erases conflict copies and unsynced canvas edits even in online projects. Wait for the canvas to sync before signing out.</p>
        <p className="mt-2">The screen editor can keep a separate recovery copy of online edits waiting to save. Sign back in with the same account in this browser to recover them.</p>
      </section>
      <section>
        <h2 className="mb-1 font-semibold">Feedback and deletion</h2>
        <p>Feedback records your selected issue, Studio screen, error category and report references. It excludes screenshots, source code and credentials. Studio deletes reports after {reportDays} days.</p>
        <p className="mt-2">In Projects, choose the trash button on a card and confirm Delete Project. Online project deletion may wait for a connection. Access ends when Studio receives the request. Studio clears this browser’s copies and removes project files in the background. Clear site data on any other device that holds local copies.</p>
      </section>
      <Link href="/privacy" className={link}>Read the privacy policy</Link>
    </article>
  </main>;
}
