'use client';

import * as React from "react";
import { usePathname } from "next/navigation";
import { ThemeProvider as NextThemesProvider } from "next-themes";

export type ThemeProviderProps = React.ComponentProps<
  typeof NextThemesProvider
>;

const SYSTEM_DARK = "(prefers-color-scheme: dark)";

/** The website follows the visitor's system until they choose a theme in the app. The app itself starts light. */
function siteTheme() {
  try {
    if (localStorage.getItem("theme")) return undefined;
  } catch {
    // Nothing can be saved here, so nothing was chosen.
  }
  return window.matchMedia(SYSTEM_DARK).matches ? "dark" : "light";
}

function onSiteThemeChange(changed: () => void) {
  const system = window.matchMedia(SYSTEM_DARK);
  system.addEventListener("change", changed);
  window.addEventListener("storage", changed);
  return () => {
    system.removeEventListener("change", changed);
    window.removeEventListener("storage", changed);
  };
}

/** The same rule before the first paint. It has to come after next-themes' own script, which only knows the app's. */
const FIRST_PAINT = `try{if(location.pathname==="/"&&!localStorage.getItem("theme")&&matchMedia("${SYSTEM_DARK}").matches){var d=document.documentElement;d.setAttribute("data-theme","dark");d.style.colorScheme="dark"}}catch(e){}`;

export function ThemeProvider({ children, ...props }: ThemeProviderProps) {
  const isSite = usePathname() === "/";
  const site = React.useSyncExternalStore(onSiteThemeChange, siteTheme, () => undefined);
  return (
    <NextThemesProvider
      attribute="data-theme"
      defaultTheme="light"
      forcedTheme={isSite ? site : undefined}
      {...props}
    >
      <script dangerouslySetInnerHTML={{ __html: FIRST_PAINT }} />
      {children}
    </NextThemesProvider>
  );
}
