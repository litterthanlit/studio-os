import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef } from "react";
import type { Bridge, PanelTab } from "../shared";
import { terminalTheme } from "./tokens";

const dark = () => window.matchMedia("(prefers-color-scheme: dark)");

/**
 * One xterm for one tab, alive for as long as the window is. It is put on the page the first time it can be seen,
 * and reports its size only when that changes while it is seen.
 */
export function useTerminal(studio: Bridge, tab: PanelTab, label: string, leave: () => void) {
  const home = useRef<HTMLDivElement>(null);
  const made = useRef<Terminal | null>(null);
  const onLeave = useRef(leave);
  const name = useRef(label);
  /** Asked for the keyboard before it was on the page. */
  const due = useRef(false);

  useEffect(() => {
    onLeave.current = leave;
    name.current = label;
    made.current?.textarea?.setAttribute("aria-label", label);
  });

  useEffect(() => {
    const element = home.current!;
    const scheme = dark();
    const theme = () => terminalTheme(scheme.matches ? "dark" : "light");
    const terminal = new Terminal({
      fontFamily: '"Geist Mono", ui-monospace, monospace', fontSize: 12, lineHeight: 1.25,
      screenReaderMode: true, minimumContrastRatio: 4.5, scrollback: 5000, theme: theme(),
      // Links printed by a program do nothing.
      linkHandler: { activate: () => {} },
    });
    made.current = terminal;
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    const mac = navigator.platform.startsWith("Mac");
    terminal.attachCustomKeyEventHandler((event) => {
      // The menu's shortcuts for the drawer and for zoom. A terminal would otherwise take them as its own keys.
      if ((mac ? event.metaKey : event.ctrlKey) && !event.altKey && ["j", "0", "=", "+", "-"].includes(event.key.toLowerCase())) return false;
      if (!(event.ctrlKey && event.shiftKey && event.key === "Tab")) return true;
      event.preventDefault();
      if (event.type === "keydown") onLeave.current();
      return false;
    });
    terminal.onData((text) => studio.ask.type(tab, text));
    const stop = studio.output(tab, (text) => (text === null ? terminal.reset() : terminal.write(text)));

    let told = "";
    let ready = false;
    const refit = () => {
      if (!ready || !element.clientWidth || !element.clientHeight) return;
      if (!terminal.element) {
        terminal.open(element);
        terminal.textarea?.setAttribute("aria-label", name.current);
        if (due.current) terminal.focus();
        due.current = false;
      }
      fit.fit();
      const size = `${terminal.cols}x${terminal.rows}`;
      if (size === told) return;
      told = size;
      studio.ask.size(tab, terminal.cols, terminal.rows);
    };
    // Measured before the font arrives, every column would be the wrong width.
    void document.fonts.load('12px "Geist Mono"').finally(() => { ready = true; refit(); });
    const observer = new ResizeObserver(refit);
    observer.observe(element);
    const recolor = () => { terminal.options.theme = theme(); };
    scheme.addEventListener("change", recolor);

    return () => {
      ready = false;
      stop();
      observer.disconnect();
      scheme.removeEventListener("change", recolor);
      terminal.dispose();
      made.current = null;
    };
  }, [studio, tab]);

  const focus = () => {
    if (made.current?.element) made.current.focus();
    else due.current = true;
  };
  return { home, focus };
}
