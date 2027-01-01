import type { Metadata } from "next";
import Link from "next/link";
import { ContactEmail, Fact, LegalPage, inlineLink, list, type LegalSection } from "@/components/legal/legal-page";
import { reportDays } from "@/lib/feedback";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "What Studio OS collects, who receives it, how long it stays and how to have it deleted.",
  alternates: { canonical: "/privacy" },
};

const SERVICES = [
  ["Vercel", "United States", "Runs the website and the temporary machines that build your app. Measures page speed."],
  ["Convex", "United States", "Stores accounts, projects, images and saved code."],
  ["GitHub", "United States", "Sends Studio the repositories you allow."],
  ["Anthropic", "United States", "Analyzes canvas images, generates designs and answers in the built-in Claude panel."],
  ["OpenAI", "United States", "Compares pictures of designs when Studio checks a generated screen or an implementation."],
  ["Resend", "United States", "Sends sign-in links and waitlist email, and holds the waitlist."],
  ["Google Fonts and Fontshare", "Their own networks", "Send fonts to your browser, and receive its IP address when they do."],
  ["Lummi", "Its own network", "Receives a short search phrase when a generated design needs a stock photo."],
] as const;

const sections: LegalSection[] = [
  {
    id: "who",
    title: "Who is responsible",
    body: <>
      <p>Studio OS is run by <Fact name="legalName" />, <Fact name="address" />. Registration: <Fact name="registration" />.</p>
      <p>Under EU data protection law we are the controller of the personal data described here. Write to <ContactEmail /> about anything on this page.</p>
    </>,
  },
  {
    id: "collect",
    title: "What we collect and why",
    body: <>
      <p>We need the first three to provide Studio to you under our <Link href="/terms" className={inlineLink}>terms</Link>.</p>
      <ul className={list}>
        <li><strong>Your account.</strong> Your email address and, if you choose one, a password. We store the password as a hash, which means we can’t read it. Your account can also hold a name and picture.</li>
        <li><strong>Your projects.</strong> Canvases, images, page pictures, designs, drafts, approvals with any reason you give, and the design preferences Studio saves for you.</li>
        <li><strong>Your code and GitHub connection.</strong> The next section explains both.</li>
      </ul>
      <p>We rely on our legitimate interest in keeping Studio secure, working and within its budget for these:</p>
      <ul className={list}>
        <li><strong>Usage and limits.</strong> Counts of imports, AI requests and their cost, linked to your account. If you’re signed out, we count some requests by IP address.</li>
        <li><strong>Security records.</strong> A log of actions such as deleting a project or creating an agent token.</li>
        <li><strong>Errors and feedback.</strong> The screen, the step that failed, the message Studio showed and a random reference. Feedback adds the issue you pick from a list. Neither includes your code or a screenshot.</li>
        <li><strong>Page speed.</strong> Load times with the page address, browser, device type, country and connection speed. Vercel Speed Insights measures this without cookies.</li>
      </ul>
      <p>If you join the waitlist, we store your email address and IP address because you asked us to write to you. You can leave the list at any time by writing to us.</p>
      <p>We don’t sell personal data, show ads or make automated decisions that have legal or similar effects on you.</p>
    </>,
  },
  {
    id: "github",
    title: "What we read from GitHub",
    body: <>
      <p>You choose which repositories the Studio GitHub App can see. Its access is read-only. It covers file contents, basic repository details and deployments, which Studio uses to find your live site. Studio can also read a public repository from its address.</p>
      <ul className={list}>
        <li><strong>On import,</strong> Studio reads a limited set of files from the app you select. It saves a summary of its pages, components and styles.</li>
        <li><strong>When you open a page to edit or play,</strong> Studio checks GitHub for newer code and downloads a copy of the repository at one commit. It keeps the download in server memory for a few minutes.</li>
        <li><strong>With your project,</strong> Studio saves the source needed for editing, the built page and your draft changes.</li>
      </ul>
      <p>Studio shows you code changes as drafts. It doesn’t write to your repository.</p>
      <p>To stop access, disconnect GitHub in Settings or remove the app on GitHub. This doesn’t delete what your projects already hold. Delete the project to remove that.</p>
    </>,
  },
  {
    id: "run",
    title: "How your app runs",
    body: <>
      <p>Studio asks before it runs your app. It builds the app in a temporary, isolated machine at Vercel that is shut down within minutes.</p>
      <ul className={list}>
        <li>The machine can reach the npm package registry while packages install. Your source isn’t there yet.</li>
        <li>Studio then blocks the machine’s network access, adds your source and builds the app.</li>
        <li>Studio may keep the installed packages for up to 24 hours so the next build is faster. This copy doesn’t include your source.</li>
        <li>The preview can’t use your signed-in session from your own app.</li>
      </ul>
      <p>The finished preview runs in your browser. We limit what it can reach, but no isolation is perfect. Import only code you trust.</p>
    </>,
  },
  {
    id: "secrets",
    title: "Secret files",
    body: <>
      <p>Studio skips files that usually hold secrets, such as <code>.env</code> files, private keys, <code>.npmrc</code> and cloud credential folders. The screen editor also looks for keys and tokens inside configuration files. It lists what it left out, except sample settings such as <code>.env.example</code> that hold no real values.</p>
      <p>These checks can miss a secret, especially one written in ordinary source code. Remove secrets from the repository before you import it. If a secret was already committed, replace it.</p>
    </>,
  },
  {
    id: "agents",
    title: "What connected agents can see",
    body: <>
      <p>You can connect a coding agent, such as Claude or Codex, through MCP. You choose whether it gets one project or all your current and future projects.</p>
      <ul className={list}>
        <li>In those projects, the agent can read and change designs, and read code, pictures, notes and edits. With access to all projects, it can also create new ones.</li>
        <li>An agent you sign in through the browser gets access for an hour at a time and can renew it for 30 days. A personal token expires after 90 days.</li>
        <li>You can revoke either in Settings.</li>
      </ul>
      <p>What the agent reads goes to the company that runs it. That company’s terms apply to its copy. We can’t delete it for you.</p>
    </>,
  },
  {
    id: "ai",
    title: "AI that Studio uses itself",
    body: <>
      <ul className={list}>
        <li><strong>Anthropic</strong> receives canvas images, including page pictures, which Studio can analyze automatically to find colors, fonts and tags. It also receives your requests and the relevant project content when you generate a design or use the built-in Claude panel.</li>
        <li><strong>OpenAI</strong> can receive pictures of designs when Studio compares a result with what you approved.</li>
      </ul>
      <p>Both say they don’t train on data sent this way by default. Both generally delete it within 30 days, and may keep it longer for safety or legal reasons. We don’t use your code or designs to train AI models.</p>
    </>,
  },
  {
    id: "services",
    title: "Who else receives data",
    body: <>
      <p>These companies process data so that Studio can work:</p>
      <dl className="divide-y divide-border-primary border-y border-border-primary">
        {SERVICES.map(([name, place, job]) => (
          <div key={name} className="py-3 sm:grid sm:grid-cols-[180px_1fr] sm:gap-x-6">
            <dt className="font-medium">{name}<span className="block text-[14px] font-normal text-text-secondary">{place}</span></dt>
            <dd>{job}</dd>
          </div>
        ))}
      </dl>
      <p><Fact name="vercelTerms" /></p>
      <p>We also share data if the law requires it, or if someone takes over Studio OS. We’d tell you before a takeover changed how your data is used.</p>
      <p>When you publish a page, anyone with its link can see it. Images on your canvas have long, random addresses that work without signing in, so treat those addresses as private.</p>
    </>,
  },
  {
    id: "transfers",
    title: "Data outside the EU",
    body: <p>Most of these companies are in the United States. Where they process personal data for us, the transfer relies on the EU–US Data Privacy Framework or the European Commission’s standard contractual clauses. Write to us if you’d like to know which applies to a company, or to get a copy.</p>,
  },
  {
    id: "keep",
    title: "How long we keep it",
    body: <ul className={list}>
      <li><strong>Projects, code drafts and images</strong> stay until you delete the project. Studio keeps the 20 newest saved versions of each canvas.</li>
      <li><strong>Your account</strong> stays until you ask us to delete it.</li>
      <li><strong>Published pages</strong> stay until you ask us to delete them. Unpublishing takes a page offline but keeps our copy.</li>
      <li><strong>Feedback</strong> is deleted after {reportDays} days.</li>
      <li><strong>Error logs</strong> stay at Vercel for up to 7 days.</li>
      <li><strong>The waitlist, usage counts, IP addresses in those counts and security records</strong> have no automatic deletion date yet. We delete them when you ask, unless we still need them for security or the law.</li>
    </ul>,
  },
  {
    id: "delete",
    title: "How to delete your data",
    body: <>
      <p><strong>A project.</strong> In Projects, choose the trash button on a card and confirm. Access ends when Studio receives the request. Studio then removes the project’s files, code drafts and images in the background. A short record of the deletion remains. Copies in our database provider’s backups expire later.</p>
      <p><strong>A published page.</strong> Unpublish it separately. Deleting the project doesn’t take it offline.</p>
      <p><strong>Your account.</strong> There’s no button for this yet. Write to <ContactEmail /> from the address you sign in with.</p>
    </>,
  },
  {
    id: "rights",
    title: "Your rights",
    body: <>
      <p>You can ask us for a copy of your personal data, in a format you can take elsewhere. You can ask us to correct it, delete it or limit how we use it. You can object when we rely on a legitimate interest, and withdraw consent at any time. We answer within one month and don’t charge for this.</p>
      <p>You can also complain to the data protection authority where you live. In Bulgaria that is the <a href="https://www.cpdp.bg" className={inlineLink}>Commission for Personal Data Protection</a>, 2 Prof. Tsvetan Lazarov Blvd., Sofia 1592.</p>
    </>,
  },
  {
    id: "browser",
    title: "Cookies and browser storage",
    body: <>
      <p>Studio has no advertising or analytics cookies. It sets one cookie while you connect GitHub, which expires after 10 minutes.</p>
      <p>Your browser’s storage holds your sign-in, theme, drafts and preferences. Studio needs these to work. <Link href="/project-data#edit" className={inlineLink}>See what signing out erases</Link>.</p>
    </>,
  },
  {
    id: "security",
    title: "Security",
    body: <p>Data is encrypted on its way to Studio and where our database provider stores it. Only you and the agents you connect can open a project, and anything you publish is public. No service can promise perfect security. If a breach is likely to put you at high risk, we’ll tell you without undue delay.</p>,
  },
  {
    id: "age",
    title: "Age",
    body: <p>You must be at least <Fact name="minimumAge" /> to use Studio. If you think a younger child has an account, write to us and we’ll delete it.</p>,
  },
  {
    id: "changes",
    title: "Changes to this policy",
    body: <p>We update this page when Studio changes what it does with data. If a change matters to you, we’ll email you before it takes effect.</p>,
  },
];

export default function PrivacyPage() {
  return <LegalPage path="/privacy" title="Privacy policy" dated sections={sections} intro={<>
    <p>This policy says what Studio OS collects, who receives it, how long it stays and how to have it deleted. It covers studio-os.io.</p>
    <p>In short: Studio reads only the repositories you allow, never writes to them, and keeps your work until you delete it. You choose which agents can see a project.</p>
  </>} />;
}
