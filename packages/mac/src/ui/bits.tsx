import { createContext, use, type ButtonHTMLAttributes } from "react";
import { runs, shortPath } from "./words";

const LOOKS = {
  primary: "bg-ink text-page font-medium hover:opacity-85 px-4",
  secondary: "border border-edge bg-surface text-ink font-medium shadow-row hover:bg-hover px-4",
  quiet: "text-second hover:bg-hover hover:text-ink px-2",
  plain: "text-ink hover:bg-hover px-2",
};

/** True inside the first run, where titles and buttons are larger and only one button stands out. */
export const Framed = createContext(false);

export function Button({ look = "secondary", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOKS }) {
  const framed = use(Framed);
  const drawn = framed && look !== "primary" ? "quiet" : look;
  const size = !framed ? "h-9" : drawn === "primary" ? "h-10 min-w-30" : "h-10";
  return <button type="button" className={`${size} rounded-panel text-[13px] transition-opacity duration-100 ${LOOKS[drawn]} ${className}`} {...rest} />;
}

/** Says what it is about to run. A long name is cut to look at, and read out whole. */
export function Run({ name, command, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { name: string; command: string }) {
  const says = runs(name, command);
  return <Button look="primary" title={says} className="max-w-full min-w-0 truncate" {...rest}>{says}</Button>;
}

export function IconButton({ label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} className={`no-drag grid size-7 flex-none place-items-center rounded-small text-second hover:bg-hover hover:text-ink ${className}`} {...rest} />;
}

/** Cut in the middle, so the folder's own name stays readable. */
export function Path({ path, className = "" }: { path: string; className?: string }) {
  const short = shortPath(path);
  const cut = short.lastIndexOf("/");
  return (
    <span title={path} className={`flex min-w-0 whitespace-pre ${className}`}>
      <span className="min-w-0 shrink-[1000] truncate">{short.slice(0, cut)}</span><span className="min-w-0 truncate">{short.slice(cut)}</span>
    </span>
  );
}

export function Activity() {
  return (
    <div aria-hidden="true" className="h-0.5 w-24 overflow-hidden rounded-full bg-line">
      <div className="travel h-full w-1/3 rounded-full bg-accent" />
    </div>
  );
}

/** What a yes to running a folder is good for. */
export const remembers = (unsure?: boolean) => (unsure
  ? "It starts another package that Studio can’t find, so Studio asks every time."
  : "Studio remembers this, and asks again if it changes.");

/** What stands behind a command, by the names in package.json. */
export const Scripts = ({ scripts, className }: { scripts: Array<[string, string]>; className: string }) => (
  <dl tabIndex={0} aria-label="Scripts it runs" className={`mb-0 overflow-auto font-mono text-xs leading-5 text-second select-text ${className}`}>
    {scripts.map(([name, text]) => (
      <div key={name}><dt className="inline text-ink">{name}</dt> <dd className="ml-0 inline break-all whitespace-pre-wrap">{text}</dd></div>
    ))}
  </dl>
);
