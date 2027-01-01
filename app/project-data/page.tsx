import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, inlineLink, type LegalSection } from "@/components/legal/legal-page";
import { reportDays } from "@/lib/feedback";

const title = "What Studio reads, runs and stores";
export const metadata: Metadata = {
  title,
  description: "What Studio OS reads from your repository, how it runs your app, what it saves and how to delete it.",
  alternates: { canonical: "/project-data" },
};

const sections: LegalSection[] = [
  {
    id: "import",
    title: "When you import",
    body: <>
      <p>Studio lists the repositories you allow on GitHub. Its access is read-only. It reads the selected app’s files to find pages, components and styles. Public page pictures are taken signed out. Private pages may show a sign-in screen.</p>
      <p>You can remove access in Studio’s Settings or on GitHub.</p>
    </>,
  },
  {
    id: "run",
    title: "Before your app runs",
    body: <>
      <p>Studio asks for permission. Check the files and commands, and remove secrets first. Studio skips common secret files, but it can’t recognize every secret.</p>
      <p>Studio installs packages, then blocks network access before building your app in an isolated, temporary copy. That copy is shut down within minutes. The preview has no access to your app’s signed-in session.</p>
      <p>Your permission can cover later choices in this browser on the same code. A changed version or build plan asks again.</p>
    </>,
  },
  {
    id: "edit",
    title: "While you edit",
    body: <>
      <p>Studio saves your canvas, images, preview, source needed for editing and draft changes with your project. Keep checks a copy and shows the code change. Your GitHub repository stays unchanged.</p>
      <p>Connected agents can read and change the designs you share with them, and read the code and edits in those projects.</p>
      <p>When image analysis is enabled, Studio can send canvas images, including page pictures, to Anthropic to identify colors, fonts and tags automatically. The privacy policy lists <Link href="/privacy#ai" className={inlineLink}>all the AI providers Studio uses</Link>.</p>
      <p>Signing out erases projects saved only in this browser, including starter canvas edits. It also erases conflict copies and unsynced canvas edits even in online projects. Wait for the canvas to sync before signing out.</p>
      <p>The screen editor can keep a separate recovery copy of online edits waiting to save. Sign back in with the same account in this browser to recover them.</p>
    </>,
  },
  {
    id: "delete",
    title: "Feedback and deletion",
    body: <>
      <p>Feedback records your selected issue, Studio screen, error category and report references. It excludes screenshots, source code and credentials. Studio deletes reports after {reportDays} days.</p>
      <p>In Projects, choose the trash button on a card and confirm Delete Project. Online project deletion may wait for a connection. Access ends when Studio receives the request. Studio clears this browser’s copies and removes project files in the background. Clear site data on any other device that holds local copies.</p>
      <p>Pages you published have their own public link. Unpublish them before you delete the project.</p>
    </>,
  },
];

export default function ProjectData() {
  return <LegalPage path="/project-data" title={title} sections={sections} intro={
    <p>This is the short version, for someone about to import an app. The <Link href="/privacy" className={inlineLink}>privacy policy</Link> and <Link href="/terms" className={inlineLink}>terms</Link> have the details. <Link href="/home" className={inlineLink}>Back to projects</Link></p>
  } />;
}
