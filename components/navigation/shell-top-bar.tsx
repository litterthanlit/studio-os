"use client";

import { SendFeedback } from "@/components/modals/send-feedback";

import * as React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTheme } from "next-themes";
import { Moon, Search, Settings, Sun } from "lucide-react";
import { LogoMark } from "@/components/navigation/logo-mark";
import { useUserDisplayProfile } from "@/lib/profile-store";
import { cn } from "@/lib/utils";

const ICON_BUTTON =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-panel text-shell-text transition-colors duration-(--duration-fast) hover:bg-shell-hover shell-focus sm:h-9 sm:w-9";

function openCommandPalette() {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true }));
}

/** The shell's only chrome: logo, search, theme, settings and account. It replaces the floating sidebar on dashboard pages. */
export function ShellTopBar() {
  const profile = useUserDisplayProfile();
  const path = usePathname();
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  const dark = mounted && resolvedTheme === "dark";
  const ThemeIcon = dark ? Moon : Sun;

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 px-4 sm:h-16 sm:px-8">
      <Link
        href="/home"
        aria-label="Studio OS home"
        className="-ml-1 flex min-h-11 items-center gap-2.5 rounded-panel px-1 shell-focus"
      >
        <LogoMark size={26} />
        <span className="text-[14px] font-medium text-shell-text">Studio OS</span>
      </Link>

      <nav aria-label="Account and tools" className="flex items-center gap-1">
        {path === "/home" && <SendFeedback screen="projects" compact="phone" />}
        <button
          type="button"
          onClick={openCommandPalette}
          aria-label="Search (⌘K)"
          className={cn(
            ICON_BUTTON,
            "sm:h-9 sm:w-auto sm:gap-2 sm:bg-shell-input sm:px-3 sm:text-[13px] sm:hover:bg-shell-hairline",
          )}
        >
          <Search size={16} strokeWidth={1.8} aria-hidden="true" />
          <span className="hidden sm:inline">Search</span>
          <kbd className="hidden font-sans text-[12px] sm:inline">⌘K</kbd>
        </button>
        <button
          type="button"
          onClick={() => setTheme(dark ? "light" : "dark")}
          aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
          className={ICON_BUTTON}
        >
          <ThemeIcon size={17} strokeWidth={1.8} aria-hidden="true" />
        </button>
        <Link href="/settings" aria-label="Settings" className={ICON_BUTTON}>
          <Settings size={17} strokeWidth={1.8} aria-hidden="true" />
        </Link>
        <Link
          href="/settings"
          aria-label={`Account: ${profile.name}`}
          className="ml-1 flex h-11 w-11 items-center justify-center rounded-panel shell-focus sm:h-9 sm:w-9"
        >
          <span
            aria-hidden="true"
            className="flex h-7 w-7 items-center justify-center rounded-full bg-shell-text text-[12px] font-medium text-shell-page"
          >
            {profile.initials}
          </span>
        </Link>
      </nav>
    </header>
  );
}
