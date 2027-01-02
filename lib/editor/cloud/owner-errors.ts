import { HAND_CHANGED, SOURCE_CHANGED, TARGET_CHANGED } from "../host";

/**
 * Only fixed messages cross the owner boundary. A build or storage error
 * can contain a person's source, private file names, or credentials.
 * Keep the conflict signals intact so a retry can't overwrite work.
 */
export const signIn = "Sign in again to continue.";
/** Why a page that loads its data on the server can't open whole. */
export const fromServer = "Its content comes from your server.";
export const changedSelection = "This page has changed since you chose it. Choose it from the list again.";
const messages: [RegExp, string][] = [
  [/^Reconnect (this repository|your own GitHub)/, "Studio can’t access this project on GitHub. Reconnect GitHub in Settings, then open the project again."],
  [/^Repository unavailable/, "Repository unavailable. Check your GitHub connection in Settings, then try again."],
  [/^(Cannot check the current branch|Unable to load source|GitHub is unavailable)/, "GitHub is unavailable. Try again in a moment or reopen a saved design."],
  [/^Sync /, "This repository or its main branch was renamed on GitHub. Choose Re-sync in Studio Settings, then open the page again."],
  [/^Link this project/, "This project isn’t linked to your GitHub repository yet. Choose Re-sync in Studio Settings, then open the page again."],
  [/^The linked project changed/, "This project now uses different code. Open the page again from your project."],
  [/^(The project moved to newer code|Pinned source is unavailable)| changed since you opened it\./, "This project has newer code. Your edits are saved. Open it again to try them on the new version."],
  [/^(The component changed|The build didn’t match|The component doesn't match)/, changedSelection],
  [/^Studio is already preparing this change/, "Studio is already preparing this change. Try Keep again when it finishes or in four minutes."],
  [/^(No editable source|Studio couldn't write)/, "Studio can’t write this edit safely. Choose a different element and try Keep again."],
  [/^(The design changed|The design is changing|Keep this version)/, "The design changed while Studio was checking it. Review your edits, then try Keep again."],
  [/^(That design no longer exists|That version is unavailable)/, "This design is no longer available. Choose another page or component."],
  [/^There’s no room/, "This project has reached its design limit. Reopen an existing design."],
  [/^Hourly preview limit/, "You’ve reached the hourly preview limit. Try again next hour or reopen a saved design."],
  [/^(The (warm preview|sandbox) expired|Preview expired|Private preview expired)/, "The preview expired. Try again to open a fresh copy."],
  [/^(The sandbox timed out|Studio took too long)/, "Studio took too long to open the preview. Try again or choose a smaller part of the page."],
  [/^(Install failed|Unable to install|The app's asset preparation failed)/, "Studio couldn’t prepare this app. Try again or ask the project’s developer to check that it builds."],
  [/^Could not confirm private sandbox isolation/, "Studio couldn’t confirm the preview was private. Try again later."],
  [/^Sandbox shutdown unconfirmed/, "Studio couldn’t confirm the preview closed. Wait a few minutes before you try again."],
  [/^(Private preview is|The design editor is disabled|Hosted components are disabled)/, "Private previews are unavailable. Try again later or return to your projects."],
  [/^(App source exceeds|Pinned source exceeds|Choose a smaller app root|Too many shared styles)/, "This app is too large to preview. Import a smaller app folder."],
  [/^Choose a smaller component|^These screens are too large/, "This preview is too large. Choose a smaller part of the page."],
  [/^(This app needs an up-to-date npm|Studio couldn’t match this app to the workspaces)/, "Studio needs an up-to-date list of public packages. Ask the developer to update the project’s dependencies, then try again."],
  [/^This app’s yarn\.lock comes from/, "This app uses Yarn 2 or 3, and Studio can only check packages from Yarn 1 or Yarn 4. Ask the developer to move to Yarn 4, then open this project again."],
  ...Object.entries({ "pnpm-lock.yaml": "pnpm", "yarn.lock": "Yarn", "bun.lock": "Bun" }).map(([file, tool]): [RegExp, string] =>
    [new RegExp("^(?:Studio can’t read this app’s|This app’s) " + file), "This app’s " + file + " is out of date, or Studio can’t read it. Ask the developer to install the packages with " + tool + " again and commit the file, then open this project again."]),
  [/^Studio couldn’t match this app’s packages/, "A package of this app didn’t match its yarn.lock, or couldn’t be downloaded, so Studio stopped. Try again. If it happens again, ask the developer to check yarn.lock."],
  [/^Studio can’t read bun\.lockb/, "This app lists its packages in bun.lockb, which Studio can’t read. Ask the developer to commit a bun.lock instead, then open this project again."],
  [/^This app uses more packages/, "This app uses more packages than Studio can add. Import a smaller app folder."],
  [/^This app installs a package without a checksum/, "Studio can’t check one of this app’s packages. Ask the developer to install the packages again and commit the new list."],
  [/^Studio needs a package-lock\.json/, "Studio needs a package-lock.json to know which packages this app uses. Add it to the repository, then open this project again."],
  [/^The package-lock\.json is in an older format/, "This app’s package-lock.json is in an older format. Ask the developer to update it, then open this project again."],
  [/^Studio couldn’t read this package-lock\.json/, "Studio couldn’t read this app’s package-lock.json. Ask the developer to update it, then open this project again."],
  [/^The package-lock\.json has a package from outside/, "Studio can’t check one of this app’s packages. Each one has to be public and have a checksum in package-lock.json."],
  [/^This app installs a package that isn’t on the public/, "This app uses a package that isn’t public. Studio can only add public ones."],
  [/^This app installs another folder that/, "This app uses another folder of the repository that its workspaces don’t name. Studio can open it once they name both folders."],
  [/^This app installs another folder/, "This app uses another folder of the repository. Studio can open it once the top package.json lists both folders under workspaces."],
  [/^Studio found no app to start/, "There’s no app to start in this folder. Import the folder whose package.json has a dev script."],
  [/^Studio can open apps whose dev script starts Vite/, "This app starts in its own way. So far Studio can open apps whose dev script starts Vite or Next.js in the app’s own folder."],
  [/^Add (?:Next\.js|Vite) to this app’s package\.json/, "This app runs Next.js or Vite without listing it in its package.json. Add it there, then open this project again."],
  [/^(?:Too many app preparation steps|App preparation requires)/, "This app runs something of its own before it starts, in a way Studio can’t repeat yet."],
  [/^(?:Unsupported repository entry|Invalid archive path)/, "Studio can’t read this repository yet. It may have more than 15,000 files, one over 12 MB, or a link from one file to another."],
  [/^(Choose a React app|Choose a valid app root|Select the app folder)/, "Studio can’t open this folder. Import the folder containing your Next.js or Vite React app."],
  [/^(Studio left out |Too many possible secret files)/, "Studio found files that may contain secrets. Ask the project owner to remove them before trying again."],
  [/^Couldn’t bundle this component offline.*Studio left out /, "Studio couldn’t open this preview offline. Choose another component or check the files left out of the copy."],
  [/^Tailwind styles are missing/, "These styles can’t load offline. Choose another page or ask the developer to include them in the app."],
  [/^This font isn’t available/, "This font can’t load offline. Choose another component or ask the developer to include the font with the app."],
  [/^This export has no editable JSX/, "There’s nothing visible to edit here. Choose a component that draws part of the page."],
  [/^(This component waits for data|This component uses code)/, "This component needs a server. Choose a component that opens without live data."],
  [/^It only sends people on/, "This page sends visitors elsewhere. Choose the destination page instead."],
  [/^Its content comes from your server/, fromServer],
  [/^(Couldn’t bundle|This component needs packages|The app did not return)/, "Studio couldn’t open this preview offline. Choose another part of the page or ask the developer to check what it needs."],
];

const byStatus: Record<number, string> = {
  400: "Studio couldn’t read this request. Reopen the page from your project and try again.",
  401: signIn,
  403: "Only the owner can edit this project. Check that you’re using the right account.",
  404: "Studio couldn’t find this design. Choose another page or component.",
  409: "The project changed. Reload to review your edits before trying again.",
  410: "This page is no longer available. Open it again from the project.",
  413: "This change is too large to save at once. Try a smaller change.",
  422: "Studio can’t open this component. Choose another part of the page.",
  429: "Studio received too many requests. Wait a few minutes and try again.",
  504: "Studio took too long to respond. Try again.",
};
const byAction: Record<string, string> = {
  build: "Studio couldn’t open this preview. Try again or choose another part of the page.",
  keep: "Studio couldn’t check this change. Try Keep again when you’re connected.",
  catalog: "Studio couldn’t find the project’s pages. Check your connection and try again.",
  sync: "Studio couldn’t confirm the save. Keep this tab open and try again.",
  draw: "Studio couldn’t check this page. Try again later.",
  reach: "Studio couldn’t check where else this appears. Try again later.",
};
const fallback = "Studio couldn’t open this design. Check your connection and try again.";
const safe = new Set([HAND_CHANGED, SOURCE_CHANGED, TARGET_CHANGED, fallback, ...messages.map(([, text]) => text),
  ...Object.values(byStatus), ...Object.values(byAction)]);

export function ownerMessage(value: unknown, status: number, action?: string) {
  if (status === 401) return signIn;
  if (typeof value === "string") {
    if (safe.has(value)) return value;
    const match = messages.find(([pattern]) => pattern.test(value));
    if (match) return match[1];
  }
  return byStatus[status] ?? (action && Object.hasOwn(byAction, action) ? byAction[action] : fallback);
}

/** Some requests succeed for only part of the page. Never rewrite a
 * successful preview, the patch for review, or the execution consent. */
export function ownerResult<T>(action: string | undefined, result: T): T {
  if (!result || typeof result !== "object") return result;
  const item = (entry: unknown) => entry && typeof entry === "object" && "ok" in entry && !entry.ok && "why" in entry
    ? { ...entry, why: ownerMessage(entry.why, 0, action) } : entry;
  if (action === "keep" && "kept" in result) return { ...result, kept: item(result.kept) };
  if (action === "draw" && "drawn" in result && Array.isArray(result.drawn)) return { ...result, drawn: result.drawn.map(item) };
  if (action === "build" && "catalog" in result) return { ...result, catalog: ownerResult("catalog", result.catalog) };
  if (action === "catalog" && "candidates" in result && Array.isArray(result.candidates))
    return { ...result, candidates: result.candidates.map(c => c?.problem ? { ...c, problem: ownerMessage(c.problem, 422) } : c) };
  return result;
}
