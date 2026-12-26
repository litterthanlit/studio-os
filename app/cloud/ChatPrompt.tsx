import { useRef, useState } from "react";
import { Check, Copy, X } from "lucide-react";

// The host fetches the authorized note and current values. Keep project files,
// private note text, tokens and session IDs off the clipboard.
export function ChatPrompt({ pin }: { pin?: number }) {
  const fallback = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);
  const prompt = "In the connected Studio OS project, " + (pin
    ? "find my current pin #" + pin + ". If it’s missing or ambiguous, ask me before continuing."
    : "resume my Studio session and read my latest saved note. Ask if the session is ambiguous.") +
    " Use my saved settings as the starting point. Propose a separate idea and leave my edits untouched.";
  return <>
    <button className="ce-text-button" type="button" title="Paste in your connected chat to ask your agent"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          setCopied(true);
        } catch { fallback.current?.showModal(); }
      }}>
      {copied ? <><Check size={14} />Paste in chat</> : <><Copy size={14} />Copy for chat</>}
    </button>
    <dialog ref={fallback} className="ce-dialog ce-panel ce-small-dialog" aria-label="Prompt for chat">
      <div className="ce-stack">
        <div className="ce-row">
          <h2>Copy into your connected chat</h2>
          <button type="button" aria-label="Close prompt" onClick={() => fallback.current?.close()}><X size={15}/></button>
        </div>
        <textarea readOnly rows={6} aria-label="Prompt for your agent" value={prompt} onFocus={e => e.target.select()} />
      </div>
    </dialog>
  </>;
}
