import type { ButtonHTMLAttributes } from "react";

const LOOKS = {
  primary: "bg-ink text-page font-medium hover:opacity-85 px-4",
  secondary: "border border-edge bg-surface text-ink font-medium shadow-row hover:bg-hover px-4",
  quiet: "text-second hover:bg-hover hover:text-ink px-2",
};

export function Button({ look = "secondary", className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof LOOKS }) {
  return <button type="button" className={`h-9 rounded-panel text-[13px] transition-opacity duration-100 ${LOOKS[look]} ${className}`} {...rest} />;
}

export function IconButton({ label, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" aria-label={label} className={`no-drag grid size-7 flex-none place-items-center rounded-small text-second hover:bg-hover hover:text-ink ${className}`} {...rest} />;
}

export function Activity() {
  return (
    <div aria-hidden="true" className="h-0.5 w-24 overflow-hidden rounded-full bg-line">
      <div className="travel h-full w-1/3 rounded-full bg-accent" />
    </div>
  );
}
