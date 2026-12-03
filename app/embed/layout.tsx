import type { ReactNode } from "react";
import { NewProjectModalProvider } from "@/components/new-project-modal";

export default function EmbedLayout({ children }: { children: ReactNode }) {
  return (
    <NewProjectModalProvider>
      <div className="flex h-dvh w-[100dvw] max-w-[100dvw] min-w-0 overflow-clip bg-[var(--canvas-workspace,#121218)]">
        <main className="flex w-full min-w-0 max-w-full flex-1 flex-col overflow-hidden">
          {children}
        </main>
      </div>
    </NewProjectModalProvider>
  );
}
