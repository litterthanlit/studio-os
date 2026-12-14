"use client";

import * as React from "react";

// The browser grants only a directory handle. Keep it in this project's mounted tree.
type Directory = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemHandle>;
};
type PickerWindow = Window & {
  showDirectoryPicker?: (options: { mode: "read" }) => Promise<Directory>;
};
type LocalFolder = {
  folder?: Directory;
  setFolder: (folder?: Directory) => void;
  begin: () => AbortController | null;
  busy: boolean;
};
const FolderContext = React.createContext<LocalFolder | null>(null);

export function RunningScreenProvider({ projectId, children }: { projectId: string; children: React.ReactNode }) {
  return <ProjectFolder key={projectId}>{children}</ProjectFolder>;
}

function ProjectFolder({ children }: { children: React.ReactNode }) {
  const [folder, setFolder] = React.useState<Directory>();
  const [busy, setBusy] = React.useState(false);
  const lock = React.useRef(false);

  function begin() {
    // All roles share a synchronous lock, including two clicks in the same render.
    if (lock.current) return null;
    const op = new AbortController();
    lock.current = true;
    setBusy(true);
    op.signal.addEventListener("abort", () => {
      lock.current = false;
      setBusy(false);
    }, { once: true });
    return op;
  }

  return <FolderContext.Provider value={{ folder, setFolder, begin, busy }}>{children}</FolderContext.Provider>;
}

// Lock the entire draft, including rendering and approval, while the folder is scanned.
export function CaptureFieldset({ disabled, ...props }: React.ComponentPropsWithoutRef<"fieldset">) {
  const session = React.useContext(FolderContext);
  return <fieldset {...props} disabled={disabled || session?.busy} />;
}

async function file(folder: FileSystemDirectoryHandle, name: string) {
  return (await folder.getFileHandle(name)).getFile();
}

// Inspect manifest timestamps only. An unreadable manifest has unknown ordering,
// so abort the entire read. The parent validates the selected pair before preview.
async function newestPair(root: Directory, signal: AbortSignal) {
  let latest: { folder: FileSystemDirectoryHandle; manifest: File } | undefined;
  let tied = false;
  for await (const entry of root.values()) {
    signal.throwIfAborted();
    if (entry.kind !== "directory" || !/^screen-[\w-]+$/.test(entry.name)) continue;
    const folder = entry as FileSystemDirectoryHandle;
    const manifest = await file(folder, "screen.json");
    if (!Number.isSafeInteger(manifest.lastModified) || manifest.lastModified <= 0) throw new Error();
    if (!latest || manifest.lastModified > latest.manifest.lastModified) {
      latest = { folder, manifest };
      tied = false;
    } else if (manifest.lastModified === latest.manifest.lastModified) {
      tied = true;
    }
  }
  signal.throwIfAborted();
  if (!latest || tied) throw new Error();
  return [await file(latest.folder, "screen.png"), latest.manifest];
}

const subscribe = () => () => {};
const supported = () => typeof (window as PickerWindow).showDirectoryPicker === "function";
const button = "editor-field min-h-7 cursor-pointer px-2 py-1 text-xs focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)] disabled:cursor-not-allowed disabled:opacity-50";

export function RunningScreenImport({ label, onRead }: { label: string; onRead: (files: File[]) => void }) {
  const session = React.useContext(FolderContext);
  const canPick = React.useSyncExternalStore(subscribe, supported, () => false);
  const task = React.useRef<AbortController | null>(null);
  const [error, setError] = React.useState("");
  React.useEffect(() => () => task.current?.abort(), []);

  async function run(action: "choose" | "read") {
    if (!session) return;
    const op = session.begin();
    if (!op) return;
    task.current = op;
    setError("");
    try {
      if (action === "choose") {
        const folder = await (window as PickerWindow).showDirectoryPicker!({ mode: "read" });
        if (folder.name !== "captures") throw new Error();
        if (!op.signal.aborted) session.setFolder(folder);
      } else if (session.folder) {
        onRead([]); // Clear a previous preview before starting the asynchronous directory scan.
        const files = await newestPair(session.folder, op.signal);
        if (!op.signal.aborted) onRead(files);
      }
    } catch (e) {
      if (!op.signal.aborted && (action === "read" || (e as Error)?.name !== "AbortError")) {
        setError(action === "choose"
          ? "Choose ~/.studio-os/captures or select a PNG and JSON manually."
          : "Could not identify one complete latest export. Select its PNG and JSON manually.");
      }
    } finally {
      op.abort();
      task.current = null;
    }
  }

  return (
    <div className="min-w-0 space-y-1 text-xs">
      <label className="block min-w-0">
        {label} · PNG + JSON
        <input type="file" accept=".png,.json" multiple disabled={session?.busy}
          className="editor-field block w-full px-2 py-1 text-[13px] focus-visible:ring-2 focus-visible:ring-[var(--ed-focus-ring)]"
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = "";
            if (files.length && !session?.busy) {
              setError("");
              onRead(files);
            }
          }} />
      </label>
      {canPick && session && (
        <div className="flex flex-wrap items-center gap-1">
          {session.folder ? (
            <>
              <button type="button" className={button} disabled={session.busy} onClick={() => void run("read")}>
                Preview latest for {label}
              </button>
              <button type="button" className={button} disabled={session.busy}
                onClick={() => { session.setFolder(); setError(""); }}>Forget folder</button>
            </>
          ) : (
            <button type="button" className={button} disabled={session.busy} onClick={() => void run("choose")}>
              Choose ~/.studio-os/captures
            </button>
          )}
        </div>
      )}
      {session?.folder && <p>The latest export may be from another project. Check the preview before uploading.</p>}
      {error && <p role="alert" className="text-error">{error}</p>}
    </div>
  );
}
