import type { Metadata } from "next";
import Link from "next/link";
import { ContactEmail, Fact, LegalPage, inlineLink, list, type LegalSection } from "@/components/legal/legal-page";

export const metadata: Metadata = {
  title: "Terms of use",
  description: "The agreement between you and Studio OS: your code stays yours, what you may bring, and what we’re each responsible for.",
  alternates: { canonical: "/terms" },
};

const sections: LegalSection[] = [
  {
    id: "agreement",
    title: "The agreement",
    body: <>
      <p>These terms are between you and <Fact name="legalName" />, <Fact name="address" />, who runs Studio OS at studio-os.io. You accept them when you create an account. If you use Studio for a company, you confirm that you may accept them on its behalf.</p>
      <p>The <Link href="/privacy" className={inlineLink}>privacy policy</Link> explains what we do with personal data.</p>
    </>,
  },
  {
    id: "early",
    title: "Studio is an early version",
    body: <>
      <p>Studio is a test release and is free. Features can change, break or go away. Keep your own copy of anything you can’t lose, and keep your code in your own repository.</p>
      <p>If we add paid plans, you’ll see the price first. We’ll charge you only if you agree to it.</p>
    </>,
  },
  {
    id: "account",
    title: "Your account",
    body: <p>You must be at least <Fact name="minimumAge" />. Use an email address you can read, keep your password and agent tokens to yourself, and tell us if someone else gets in. You’re responsible for what the people and agents you let in do with your account.</p>,
  },
  {
    id: "ownership",
    title: "Your work stays yours",
    body: <>
      <p>You keep all rights to your code, images and designs. We claim no rights to what you make in Studio.</p>
      <p>You allow us to copy, store, build, display and send your work to the <Link href="/privacy#services" className={inlineLink}>services we use</Link>, only to provide, secure and fix Studio for you. This permission ends when you delete the work, apart from the time deletion and backups take.</p>
      <p>We won’t use your work to train AI models, or show it publicly without asking you.</p>
    </>,
  },
  {
    id: "bring",
    title: "What you may bring",
    body: <>
      <p>Import a repository only if you own it or its owner allows this use. That includes your employer or client. Before you import:</p>
      <ul className={list}>
        <li>Remove passwords, keys and other secrets. Studio’s <Link href="/privacy#secrets" className={inlineLink}>secret checks</Link> can miss some.</li>
        <li>Don’t include real customer data or other people’s private information.</li>
        <li>Check that the licenses of the code and images allow what you plan to do.</li>
      </ul>
    </>,
  },
  {
    id: "running",
    title: "Running your app",
    body: <p>Studio shows you the commands before it runs them. When you agree, you allow Studio to install your app’s packages and run its code in a <Link href="/privacy#run" className={inlineLink}>temporary, isolated machine</Link>. Packages come from other people and we don’t check them. Run only code you trust.</p>,
  },
  {
    id: "ai",
    title: "Agents and AI",
    body: <>
      <p>You decide which agents to connect and what they can reach. Your agreement with the agent’s provider covers what it does with your work.</p>
      <p>AI can be wrong, and it can produce similar results for other people. Studio’s checks don’t catch everything. Review every design and code change before you use it. You’re responsible for what you merge or publish.</p>
    </>,
  },
  {
    id: "publish",
    title: "Pages you publish",
    body: <p>Anyone with the link to a published page can open it. You’re responsible for what it says and shows. You can unpublish it at any time. Deleting the project doesn’t unpublish it.</p>,
  },
  {
    id: "rules",
    title: "What isn’t allowed",
    body: <>
      <p>Don’t use Studio to:</p>
      <ul className={list}>
        <li>break the law or someone else’s rights</li>
        <li>publish content that is illegal, deceives people or collects their passwords</li>
        <li>run malware, mine cryptocurrency or attack another system</li>
        <li>open accounts, projects or code that you have no permission to access</li>
        <li>get around usage limits or the isolation around running apps</li>
      </ul>
      <p>To report a security problem in Studio, write to us before you tell others. Test only with your own account and projects.</p>
    </>,
  },
  {
    id: "reports",
    title: "Report content",
    body: <>
      <p>If you think something hosted by Studio is illegal or breaks these terms, write to <ContactEmail />. Include its exact address, what is wrong with it, and your name and email address. You can leave out your name if the report is about the sexual abuse of a child.</p>
      <p>A person reads each report. We’ll confirm that we received it and tell you what we decide. If we remove or limit your content or account, we’ll tell you why, unless the law stops us. You can reply to ask for another look, and you can still go to court.</p>
      <p>The same address is our contact point for users and for public authorities. You can write in <Fact name="languages" />.</p>
    </>,
  },
  {
    id: "ending",
    title: "Leaving and suspension",
    body: <>
      <p>You can stop using Studio at any time. <Link href="/privacy#delete" className={inlineLink}>Delete your projects or ask us to delete your account</Link>.</p>
      <p>We can limit or close an account that seriously or repeatedly breaks these terms, or that puts Studio or other people at risk. We’ll warn you first when that’s safe and possible.</p>
      <p>If we close Studio or a major part of it, we’ll email you at least 30 days before, so you can save your work. We may have to act faster for security or legal reasons.</p>
    </>,
  },
  {
    id: "ours",
    title: "What belongs to us",
    body: <p>Studio’s own software, name and design belong to us or to the people who license them to us. Open source parts keep their own licenses. If you send us ideas about Studio, we may use them without owing you anything.</p>,
  },
  {
    id: "responsibility",
    title: "What we’re responsible for",
    body: <>
      <p>We provide Studio with reasonable care. Because it’s an early, free version, we don’t promise that it will always be available, free of errors or right for a particular purpose.</p>
      <p>Nothing here limits our responsibility for harm we cause on purpose or through gross negligence, for death or injury, or for anything else the law doesn’t let us limit. If you’re a consumer, you keep every right the law gives you, including rights about faulty digital services.</p>
      <p>Apart from that, we aren’t responsible for losses we couldn’t reasonably foresee, for what connected agents and other services do, or for work you didn’t back up. If you use Studio for business, we also aren’t responsible for lost profit, and our total responsibility is limited to <Fact name="liabilityCap" />.</p>
    </>,
  },
  {
    id: "changes",
    title: "Changes to these terms",
    body: <p>If we change these terms in a way that matters to you, we’ll email you at least 30 days before. If you don’t agree, you can leave before the change takes effect. We may make a change sooner when the law requires it.</p>,
  },
  {
    id: "law",
    title: "Law and disputes",
    body: <>
      <p><Fact name="governingLaw" /> applies to these terms. If you’re a consumer, the protections of the country where you live still apply, and you can go to court there.</p>
      <p>Write to us first if something goes wrong. We’ll try to fix it with you.</p>
    </>,
  },
  {
    id: "contact",
    title: "Contact",
    body: <p><Fact name="legalName" />, <Fact name="address" />. Registration: <Fact name="registration" />. Email: <ContactEmail />.</p>,
  },
];

export default function TermsPage() {
  return <LegalPage path="/terms" title="Terms of use" dated sections={sections} intro={<>
    <p>These terms are the agreement for using Studio OS.</p>
    <p>In short: your work stays yours. Bring only code you’re allowed to use, and remove secrets first. Studio is an early version, so check its results and keep your own copies.</p>
  </>} />;
}
