"use client";

import * as React from "react";
import { useTheme } from "next-themes";
import { cn } from "@/lib/utils";
import { IconChevronDown } from "@/app/canvas-v1/components/EditorIcons";
import {
  EDITOR_THEME_STORAGE_KEY,
  readEditorThemePreference,
  writeEditorThemePreference,
  type EditorThemePreference,
} from "@/lib/editor-theme-preference";
import { useUserDisplayProfile, writeStoredProfile } from "@/lib/profile-store";
import { AgentConnectionsSection } from "./AgentConnectionsSection";
import { GitHubConnectionSection } from "./GitHubConnectionSection";
import { SettingsAccountAuth } from "./SettingsAccountAuth";

// ─── Primitives ───────────────────────────────────────────────────────────────

function FieldLabel({ children }: { children: React.ReactNode }) {
  return (
    <label className="mb-1.5 block text-[12px] font-medium text-text-secondary">
      {children}
    </label>
  );
}

function FieldHint({ children }: { children: React.ReactNode }) {
  return <p className="mt-1 text-[11px] text-text-muted">{children}</p>;
}

function SectionGroup({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <span className="mono-kicker mb-3 block">{label}</span>
      <div className="rounded-[6px] border border-border bg-card-bg p-6 space-y-5">
        {children}
      </div>
    </div>
  );
}

function SegmentedThemeControl({
  value,
  onChange,
  options,
}: {
  value: string | null;
  onChange: (v: string) => void;
  options: readonly string[];
}) {
  return (
    <div className="inline-flex mt-2 rounded-[6px] border border-border bg-card-bg p-0.5">
      {options.map((opt) => {
        const active = value === opt;
        return (
          <button
            key={opt}
            type="button"
            onClick={() => onChange(opt)}
            aria-pressed={active}
            className={cn(
              "rounded-[4px] px-4 py-2 text-[13px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30",
              active
                ? "bg-button-primary-bg text-button-primary-text"
                : "bg-transparent text-text-secondary hover:bg-surface-hover"
            )}
          >
            {opt.charAt(0).toUpperCase() + opt.slice(1)}
          </button>
        );
      })}
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const { theme, setTheme } = useTheme();
  const profile = useUserDisplayProfile();
  const [mounted, setMounted] = React.useState(false);
  const [name, setName] = React.useState("");
  const [nameDirty, setNameDirty] = React.useState(false);
  const [clearConfirm, setClearConfirm] = React.useState(false);
  const [editorChromeTheme, setEditorChromeTheme] = React.useState<EditorThemePreference>("system");
  const [hasStoredEditorTheme, setHasStoredEditorTheme] = React.useState(false);
  const [showEditorChrome, setShowEditorChrome] = React.useState(false);
  const [savedNotice, setSavedNotice] = React.useState<"" | "name">("");
  const didInitDisclosureRef = React.useRef(false);

  React.useEffect(() => {
    setEditorChromeTheme(readEditorThemePreference());
    try {
      const raw = localStorage.getItem(EDITOR_THEME_STORAGE_KEY);
      setHasStoredEditorTheme(raw === "light" || raw === "dark" || raw === "system");
    } catch {
      setHasStoredEditorTheme(false);
    }
    setMounted(true);
  }, []);

  React.useEffect(() => {
    if (nameDirty) return;
    const derived =
      profile.storedName.trim() ||
      profile.user?.name?.trim() ||
      profile.user?.email?.split("@")[0]?.trim() ||
      "";
    setName(derived);
  }, [nameDirty, profile.storedName, profile.user]);

  React.useEffect(() => {
    const onThemePref = (e: Event) => {
      const ce = e as CustomEvent<EditorThemePreference>;
      if (ce.detail === "light" || ce.detail === "dark" || ce.detail === "system") {
        setEditorChromeTheme(ce.detail);
        setHasStoredEditorTheme(true);
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key !== EDITOR_THEME_STORAGE_KEY || e.storageArea !== localStorage) return;
      if (e.newValue === "light" || e.newValue === "dark" || e.newValue === "system") {
        setEditorChromeTheme(e.newValue);
        setHasStoredEditorTheme(true);
      }
    };
    window.addEventListener("studio-os:editor-theme-preference", onThemePref);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener("studio-os:editor-theme-preference", onThemePref);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  React.useEffect(() => {
    if (!savedNotice) return;
    const timeout = setTimeout(() => setSavedNotice(""), 1500);
    return () => clearTimeout(timeout);
  }, [savedNotice]);

  const activeTheme: EditorThemePreference | null = mounted
    ? theme === "light" || theme === "dark" || theme === "system"
      ? theme
      : "light"
    : null;

  React.useEffect(() => {
    if (!mounted || didInitDisclosureRef.current || !activeTheme) return;
    didInitDisclosureRef.current = true;
    if (hasStoredEditorTheme && editorChromeTheme !== activeTheme) {
      setShowEditorChrome(true);
    }
  }, [mounted, activeTheme, hasStoredEditorTheme, editorChromeTheme]);

  function saveName() {
    const trimmed = name.trim();
    writeStoredProfile({ name: trimmed });
    setName(trimmed);
    setNameDirty(false);
    setSavedNotice("name");
  }

  function handleTheme(value: string) {
    const next = value as EditorThemePreference;
    setTheme(next);
    writeEditorThemePreference(next);
    setEditorChromeTheme(next);
    setHasStoredEditorTheme(true);
  }

  function handleEditorChromeTheme(value: string) {
    const next = value as EditorThemePreference;
    writeEditorThemePreference(next);
    setEditorChromeTheme(next);
    setHasStoredEditorTheme(true);
  }

  function handleClearCache() {
    const keysToRemove = Object.keys(localStorage).filter((k) =>
      k.startsWith("studio-os")
    );
    keysToRemove.forEach((k) => localStorage.removeItem(k));
    setClearConfirm(false);
    window.location.reload();
  }

  const themeOptions = ["light", "dark", "system"] as const;

  return (
    <div className="relative z-10 mx-auto max-w-[600px] animate-in fade-in slide-in-from-bottom-2 pt-16 pb-20 duration-300 ease-out text-text-primary">
      {/* ── Header ── */}
      <div className="mb-10">
        <h1 className="font-serif text-[32px] font-normal tracking-[-0.02em] text-text-primary leading-[1.1]">
          Settings
        </h1>
      </div>

      <div className="space-y-12">
        {/* ── Account ── */}
        <SectionGroup label="Account">
          <SettingsAccountAuth />
          <div>
            <FieldLabel>Name</FieldLabel>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={name}
                placeholder="Your name"
                onChange={(e) => { setName(e.target.value); setNameDirty(true); }}
                onKeyDown={(e) => { if (e.key === "Enter") saveName(); }}
                className="w-56 border border-border rounded-[2px] bg-bg-input px-3 py-2 text-[13px] text-text-primary placeholder:text-text-muted outline-none transition-colors focus:border-border-hover focus:ring-2 focus:ring-accent-light/50"
              />
              {nameDirty && (
                <button
                  type="button"
                  onClick={saveName}
                  className="rounded-[4px] bg-button-primary-bg px-3 py-2 text-[12px] font-medium text-button-primary-text transition-colors hover:bg-accent-hover"
                >
                  Save
                </button>
              )}
              {savedNotice === "name" && (
                <span className="text-[11px] font-mono text-emerald-600">Saved</span>
              )}
            </div>
          </div>
        </SectionGroup>

        {/* ── Appearance ── */}
        <SectionGroup label="Appearance">
          <div>
            <FieldLabel>Theme</FieldLabel>
            <FieldHint>Applies across the dashboard and canvas editor chrome.</FieldHint>
            <SegmentedThemeControl value={activeTheme} onChange={handleTheme} options={themeOptions} />
          </div>
          <div className="pt-1">
            <button
              type="button"
              aria-expanded={showEditorChrome}
              onClick={() => setShowEditorChrome((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-[12px] text-text-muted transition-colors duration-150 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 rounded-[4px]"
            >
              <span>Customize editor chrome separately</span>
              <IconChevronDown
                size={12}
                strokeWidth={1.1}
                className={cn("transition-transform duration-150", showEditorChrome && "rotate-180")}
              />
            </button>
            {showEditorChrome && (
              <div className="mt-3 border-t border-border/60 pt-4">
                <FieldLabel>Editor chrome</FieldLabel>
                <FieldHint>
                  Fullscreen canvas: panel chrome and workspace follow light or dark; frames stay a light
                  “paper” surface. Syncs with the rail theme control.
                </FieldHint>
                <SegmentedThemeControl
                  value={mounted ? editorChromeTheme : null}
                  onChange={handleEditorChromeTheme}
                  options={themeOptions}
                />
              </div>
            )}
          </div>
        </SectionGroup>

        {/* ── Connections ── */}
        <SectionGroup label="Connections">
          <div className="border-b border-border pb-6">
            <div className="mb-3 text-[13px] text-text-primary">GitHub (Read-only)</div>
            <GitHubConnectionSection />
          </div>
          <div>
            <div className="mb-3 text-[13px] text-text-primary">Agents</div>
            <AgentConnectionsSection />
          </div>
        </SectionGroup>

        {/* ── Data ── */}
        <SectionGroup label="Data">
          <div className="flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[13px] text-text-primary">Clear local cache</div>
              <FieldHint>
                Clears local browser drafts and preferences. Cloud-synced projects stay safe in your account.
              </FieldHint>
            </div>
            {clearConfirm ? (
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => setClearConfirm(false)}
                  className="rounded-[4px] border border-border px-3 py-1.5 text-[12px] text-text-secondary transition-colors duration-150 hover:border-border-hover hover:text-text-primary"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleClearCache}
                  className="rounded-[4px] bg-red-600 px-3 py-1.5 text-[12px] font-medium text-white transition-colors duration-150 hover:bg-red-700"
                >
                  Confirm clear
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setClearConfirm(true)}
                className="shrink-0 rounded-[4px] border border-border px-3 py-1.5 text-[12px] text-red-500 transition-colors duration-150 hover:border-red-500/40 hover:bg-red-500/5 hover:text-red-600"
              >
                Clear cache
              </button>
            )}
          </div>
        </SectionGroup>

        {/* ── About ── */}
        <SectionGroup label="About">
          <div className="flex items-center justify-between">
            <span className="text-[13px] text-text-primary">Version</span>
            <span className="font-mono text-[12px] text-text-muted">0.1.0</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-[13px] text-text-primary">Studio OS</span>
            <span className="text-[12px] text-text-muted">Built for designers who think in systems.</span>
          </div>
        </SectionGroup>
      </div>
    </div>
  );
}
