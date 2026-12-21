"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";
import { useTheme } from "next-themes";
import { Database, GitBranch, Terminal, User } from "lucide-react";
import { cn } from "@/lib/utils";
import { IconChevronDown } from "@/app/canvas-v1/components/EditorIcons";
import {
  EDITOR_THEME_STORAGE_KEY,
  readEditorThemePreference,
  writeEditorThemePreference,
  type EditorThemePreference,
} from "@/lib/editor-theme-preference";
import { useUserDisplayProfile, writeStoredProfile } from "@/lib/profile-store";
import { clearProjectCache } from "@/lib/project-store";
import { isLocalOnlyDeployment } from "@/lib/convex/is-configured";
import { useNewProjectModal } from "@/components/new-project-modal";
import { AgentConnectionsSection } from "./AgentConnectionsSection";
import { GitHubConnectionSection } from "./GitHubConnectionSection";
import { SettingsAccountAuth } from "./SettingsAccountAuth";

type SettingsSectionId = "general" | "github" | "agents" | "data";

const SETTINGS_NAV: ReadonlyArray<{
  id: SettingsSectionId;
  label: string;
  icon: React.ElementType;
}> = [
  { id: "general", label: "General", icon: User },
  { id: "github", label: "GitHub", icon: GitBranch },
  { id: "agents", label: "Agents & IDE", icon: Terminal },
  { id: "data", label: "Data & About", icon: Database },
];

// ─── Primitives ───────────────────────────────────────────────────────────────

function SectionGroup({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-[13.5px] font-medium text-text-primary">{title}</h2>
        {description ? (
          <p className="mt-0.5 text-[12px] text-text-muted">{description}</p>
        ) : null}
      </div>
      <div className="overflow-hidden rounded-[6px] border border-border bg-card-bg divide-y divide-border">
        {children}
      </div>
    </section>
  );
}

function ThemePreviewCards({
  value,
  onChange,
  options,
}: {
  value: EditorThemePreference | null;
  onChange: (v: EditorThemePreference) => void;
  options: readonly EditorThemePreference[];
}) {
  return (
    <div className="grid grid-cols-3 gap-2.5">
      {options.map((opt) => {
        const active = value === opt;
        const label = opt.charAt(0).toUpperCase() + opt.slice(1);
        return (
          <button
            key={opt}
            type="button"
            onClick={() => onChange(opt)}
            aria-pressed={active}
            className={cn(
              "group flex flex-col overflow-hidden rounded-[6px] border text-left transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/35",
              active
                ? "border-accent ring-1 ring-accent/30 bg-bg-input"
                : "border-border bg-bg-input hover:border-border-hover"
            )}
          >
            {/* Schematic mini-app chrome thumbnail */}
            <div className="relative h-14 w-full overflow-hidden border-b border-border/70">
              {opt === "light" ? (
                <div className="flex h-full w-full bg-[#FAFAF8] p-1.5 gap-1.5">
                  <div className="w-4 rounded-[2px] bg-[#EFEFEC]" />
                  <div className="flex-1 rounded-[2px] border border-[#EAEAE4] bg-[#FFFFFF] p-1.5 space-y-1">
                    <div className="h-1.5 w-8 rounded-[2px] bg-[#4B57DB]" />
                    <div className="h-1 w-11 rounded-[2px] bg-[#D8D8D2]" />
                    <div className="h-1 w-7 rounded-[2px] bg-[#EAEAE4]" />
                  </div>
                </div>
              ) : opt === "dark" ? (
                <div className="flex h-full w-full bg-[#111118] p-1.5 gap-1.5">
                  <div className="w-4 rounded-[2px] bg-[#1F1F25]" />
                  <div className="flex-1 rounded-[2px] border border-[#2A2A35] bg-[#1A1A22] p-1.5 space-y-1">
                    <div className="h-1.5 w-8 rounded-[2px] bg-[#4B57DB]" />
                    <div className="h-1 w-11 rounded-[2px] bg-[#3A3A48]" />
                    <div className="h-1 w-7 rounded-[2px] bg-[#2C2C38]" />
                  </div>
                </div>
              ) : (
                <div className="grid h-full w-full grid-cols-2">
                  <div className="flex bg-[#FAFAF8] p-1.5">
                    <div className="w-full rounded-[2px] border border-[#EAEAE4] bg-[#FFFFFF] p-1 space-y-1">
                      <div className="h-1.5 w-5 rounded-[2px] bg-[#4B57DB]" />
                      <div className="h-1 w-7 rounded-[2px] bg-[#D8D8D2]" />
                    </div>
                  </div>
                  <div className="flex bg-[#111118] p-1.5">
                    <div className="w-full rounded-[2px] border border-[#2A2A35] bg-[#1A1A22] p-1 space-y-1">
                      <div className="h-1.5 w-5 rounded-[2px] bg-[#4B57DB]" />
                      <div className="h-1 w-7 rounded-[2px] bg-[#3A3A48]" />
                    </div>
                  </div>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between px-2.5 py-2">
              <span
                className={cn(
                  "text-[12px]",
                  active ? "font-medium text-accent" : "text-text-secondary"
                )}
              >
                {label}
              </span>
              <span
                className={cn(
                  "size-2 rounded-full transition-colors",
                  active ? "bg-accent" : "bg-border"
                )}
              />
            </div>
          </button>
        );
      })}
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
    <div className="inline-flex rounded-[4px] border border-border bg-bg-input p-0.5">
      {options.map((opt) => {
        const active = value === opt;
        return (
          <button
            key={opt}
            type="button"
            onClick={() => onChange(opt)}
            aria-pressed={active}
            className={cn(
              "rounded-[4px] px-3 py-1.5 text-[12px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30",
              active
                ? "bg-accent font-medium text-white"
                : "bg-transparent text-text-secondary hover:bg-surface-hover hover:text-text-primary"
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
  return (
    <React.Suspense fallback={null}>
      <SettingsContent />
    </React.Suspense>
  );
}

function SettingsContent() {
  const { openModal } = useNewProjectModal();
  const githubAvailable = !isLocalOnlyDeployment();
  const { theme, setTheme } = useTheme();
  const profile = useUserDisplayProfile();
  const searchParams = useSearchParams();
  const tabParam = searchParams.get("tab");
  const activeTab = searchParams.has("github")
    ? "github"
    : SETTINGS_NAV.find(({ id }) => id === tabParam)?.id ?? "general";
  const [visitedTabs, setVisitedTabs] = React.useState({ github: false, agents: false });
  const [mounted, setMounted] = React.useState(false);
  const [name, setName] = React.useState("");
  const [nameDirty, setNameDirty] = React.useState(false);
  const [clearConfirm, setClearConfirm] = React.useState(false);
  const [cacheNotice, setCacheNotice] = React.useState("");
  const [nameError, setNameError] = React.useState("");
  const [editorChromeTheme, setEditorChromeTheme] = React.useState<EditorThemePreference>("system");
  const [hasStoredEditorTheme, setHasStoredEditorTheme] = React.useState(false);
  const [showEditorChrome, setShowEditorChrome] = React.useState(false);
  const [savedNotice, setSavedNotice] = React.useState<"" | "name">("");
  const didInitDisclosureRef = React.useRef(false);

  // Keep the GitHub popup listener and a newly generated agent token across section changes.
  if ((activeTab === "github" || activeTab === "agents") && !visitedTabs[activeTab]) {
    setVisitedTabs({ ...visitedTabs, [activeTab]: true });
  }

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

  function selectTab(nextTab: SettingsSectionId) {
    if (nextTab === activeTab) return;
    setClearConfirm(false);
    setCacheNotice("");
    const url = new URL(window.location.href);
    url.searchParams.delete("github");
    if (nextTab === "general") {
      url.searchParams.delete("tab");
    } else {
      url.searchParams.set("tab", nextTab);
    }
    window.history.pushState(null, "", url);
  }

  function saveName() {
    const trimmed = name.trim();
    try {
      writeStoredProfile({ name: trimmed });
    } catch {
      setNameError("Couldn’t save your name. Check browser storage and try again.");
      return;
    }
    setNameError("");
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
    try {
      const count = clearProjectCache();
      setCacheNotice(count ? "Cached copies cleared." : "No cached copies to clear.");
    } catch {
      setCacheNotice("Couldn’t clear cached copies. Check browser storage and try again.");
    }
    setClearConfirm(false);
  }

  const themeOptions = ["light", "dark", "system"] as const;

  return (
    <div className="@container relative z-10 mx-auto max-w-[960px] pt-2 pb-20 text-text-primary sm:pt-6">
      {/* ── Header ── */}
      <div className="mb-5">
        <h1 className="text-[22px] font-medium leading-tight tracking-[-0.02em] text-shell-text sm:text-[24px]">
          Settings
        </h1>
        <p className="mt-1.5 text-[13px] text-text-secondary">
          Workspace preferences, repository access, and connected coding agents.
        </p>
      </div>

      {/* ── 2-Column Workspace ── */}
      <div className="grid grid-cols-1 gap-6 @min-[720px]:grid-cols-[196px_minmax(0,1fr)] @min-[720px]:gap-12">
        {/* All four sections stay visible on phones. */}
        <nav
          aria-label="Settings sections"
          className="grid grid-cols-2 gap-1 @min-[520px]:grid-cols-4 @min-[720px]:sticky @min-[720px]:top-10 @min-[720px]:grid-cols-1 @min-[720px]:self-start"
        >
          {SETTINGS_NAV.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectTab(item.id)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group relative flex min-h-10 items-center gap-2 rounded-[4px] px-2.5 py-2 text-[13px] transition-colors duration-150 shell-focus",
                  active
                    ? "bg-accent-light/35 font-medium text-accent"
                    : "text-text-secondary hover:bg-surface-hover hover:text-text-primary"
                )}
              >
                {active ? (
                  <span
                    aria-hidden="true"
                    className="hidden @min-[720px]:block absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-full bg-accent"
                  />
                ) : null}
                <Icon
                  size={14}
                  strokeWidth={1.6}
                  className={cn(
                    "shrink-0 transition-colors",
                    active ? "text-accent" : "text-text-muted group-hover:text-text-secondary"
                  )}
                />
                <span className="whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Right Content Column */}
        <div className="@container min-w-0 space-y-8">
          {activeTab === "general" ? (
            <>
              <SectionGroup
                title="Account"
                description="Your session identity and how your name appears in the workspace."
              >
                <div className="px-5 py-4">
                  <SettingsAccountAuth />
                </div>
                <div className="flex flex-col gap-3 px-5 py-4 @min-[460px]:flex-row @min-[460px]:items-center @min-[460px]:justify-between @min-[460px]:gap-6">
                  <div className="min-w-0">
                    <label
                      htmlFor="settings-display-name"
                      className="block text-[13px] font-medium text-text-primary"
                    >
                      Display name
                    </label>
                    <p className="mt-0.5 text-[11.5px] text-text-muted">
                      Used for your profile in this browser.
                    </p>
                  </div>
                  <div className="flex min-w-0 items-center gap-2 @min-[460px]:shrink-0">
                    <input
                      id="settings-display-name"
                      type="text"
                      value={name}
                      placeholder="Your name"
                      onChange={(e) => {
                        setName(e.target.value);
                        setNameDirty(true);
                        setNameError("");
                        setSavedNotice("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) saveName();
                      }}
                      className="w-52 min-w-0 rounded-[4px] border border-border bg-bg-input px-3 py-1.5 text-[13px] text-text-primary placeholder:text-text-muted outline-none transition-colors focus:border-border-hover focus:ring-2 focus:ring-accent-light/40"
                    />
                    {nameDirty ? (
                      <button
                        type="button"
                        onClick={saveName}
                        className="rounded-[4px] bg-accent px-3 py-1.5 text-[12px] font-medium text-white transition-colors hover:bg-accent-hover"
                      >
                        Save
                      </button>
                    ) : null}
                    {savedNotice === "name" ? (
                      <span role="status" className="text-xs text-shell-secondary">
                        Saved
                      </span>
                    ) : null}
                  </div>
                </div>
                {nameError && <p role="alert" className="px-5 py-3 text-[13px] text-destructive">{nameError}</p>}
              </SectionGroup>

              <SectionGroup
                title="Appearance"
                description="Choose how Studio OS looks across the dashboard and canvas chrome."
              >
                <div className="space-y-3 px-5 py-4">
                  <div>
                    <div className="text-[13px] font-medium text-text-primary">Interface theme</div>
                    <p className="mt-0.5 text-[11.5px] text-text-muted">
                      Applies across the dashboard and canvas editor chrome.
                    </p>
                  </div>
                  <ThemePreviewCards
                    value={activeTheme}
                    onChange={handleTheme}
                    options={themeOptions}
                  />
                </div>

                <div className="px-5 py-3.5">
                  <button
                    type="button"
                    aria-expanded={showEditorChrome}
                    onClick={() => setShowEditorChrome((prev) => !prev)}
                    className="inline-flex items-center gap-1.5 rounded-[4px] text-[12px] text-text-muted transition-colors duration-150 hover:text-text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
                  >
                    <span>Customize editor chrome separately</span>
                    <IconChevronDown
                      size={12}
                      strokeWidth={1.1}
                      className={cn(
                        "transition-transform duration-150",
                        showEditorChrome && "rotate-180"
                      )}
                    />
                  </button>

                  {showEditorChrome ? (
                    <div className="mt-3 flex flex-col gap-3 border-t border-border/60 pt-3.5 @min-[460px]:flex-row @min-[460px]:items-center @min-[460px]:justify-between">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-text-primary">
                          Editor chrome
                        </div>
                        <p className="mt-0.5 text-[11.5px] text-text-muted">
                          Panel chrome and workspace follow light or dark; artboards stay crisp
                          paper. Syncs with the rail control.
                        </p>
                      </div>
                      <div className="shrink-0">
                        <SegmentedThemeControl
                          value={mounted ? editorChromeTheme : null}
                          onChange={handleEditorChromeTheme}
                          options={themeOptions}
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              </SectionGroup>
            </>
          ) : null}

          {visitedTabs.github ? (
            <section hidden={activeTab !== "github"} className="space-y-3">
              <div>
                <h2 className="text-[13.5px] font-medium text-text-primary">GitHub</h2>
                <p className="mt-0.5 text-[12px] text-text-muted">
                  {githubAvailable
                    ? "Connect repositories to import tokens, fonts, routes, and component catalogs."
                    : "GitHub connections require a Studio account. This workspace can read a project folder in your browser."}
                </p>
              </div>
              <div className="rounded-[6px] border border-border bg-card-bg p-5">
                {githubAvailable ? <GitHubConnectionSection /> : (
                  <button type="button" className="shell-button-primary h-11 px-4 text-[14px]" onClick={() => openModal("folder")}>
                    Import a folder
                  </button>
                )}
              </div>
            </section>
          ) : null}

          {visitedTabs.agents ? (
            <section hidden={activeTab !== "agents"} className="space-y-3">
              <div>
                <h2 className="text-[13.5px] font-medium text-text-primary">Agents &amp; IDE</h2>
                <p className="mt-0.5 text-[12px] text-text-muted">
                  Connect coding agents over MCP OAuth or personal access tokens, and open the canvas in your IDE.
                </p>
              </div>
              <AgentConnectionsSection />
            </section>
          ) : null}

          {activeTab === "data" ? (
            <>
              <SectionGroup
                title="Storage"
                description="Manage cached copies in this browser."
              >
                <div className="flex flex-col items-start gap-4 px-5 py-4 @min-[480px]:flex-row @min-[480px]:items-center @min-[480px]:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] font-medium text-text-primary">
                      Clear local cache
                    </div>
                    <p className="mt-1 text-[13px] leading-relaxed text-shell-secondary">
                      Removes duplicate files and copies of canvases saved to the cloud. Local projects,
                      unsynced edits, backups and preferences stay in this browser.
                    </p>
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
                      onClick={() => {
                        setCacheNotice("");
                        setClearConfirm(true);
                      }}
                      className="shrink-0 rounded-[4px] border border-border px-3 py-1.5 text-[12px] text-red-500 transition-colors duration-150 hover:border-red-500/40 hover:bg-red-500/5 hover:text-red-600"
                    >
                      Clear cache
                    </button>
                  )}
                </div>
                {cacheNotice && <p role="status" className="px-5 py-3 text-[13px] text-shell-secondary">{cacheNotice}</p>}
              </SectionGroup>

              <SectionGroup title="About">
                <div className="flex items-center justify-between px-5 py-3.5">
                  <span className="text-[13px] text-text-primary">Version</span>
                  <span className="font-mono text-[12px] tabular-nums text-text-muted">
                    0.1.0
                  </span>
                </div>
                <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                  <span className="text-[13px] text-text-primary">Studio OS</span>
                  <span className="text-[12px] text-text-muted">
                    Built for designers who think in systems.
                  </span>
                </div>
              </SectionGroup>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
