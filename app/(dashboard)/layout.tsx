import type { ReactNode } from "react";
import { ShellTopBar } from "@/components/navigation/shell-top-bar";
import { CommandPalette } from "@/components/navigation/command-palette";
import { NewProjectModalProvider } from "@/components/new-project-modal";
import { hostedEditorEnabled } from "@/lib/editor/cloud/enabled";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return (
    <NewProjectModalProvider editorEnabled={hostedEditorEnabled()}>
      <div className="app-shell flex h-dvh flex-col" data-surface="shell">
        <ShellTopBar />

        <main className="relative flex-1 overflow-y-auto bg-transparent">
          <div className="mx-auto max-w-7xl px-4 pb-16 pt-4 sm:px-8 sm:pt-6">
            {children}
          </div>
        </main>

        <CommandPalette showTrigger={false} />
      </div>
    </NewProjectModalProvider>
  );
}
