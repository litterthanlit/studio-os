/** Why Studio can't open an app, in words for the person who chose it. They reach the owner exactly as they are. */
export const refusals = {
  noApp: "There’s no app in this folder. Import the folder that holds your Next.js or Vite app.",
  otherFramework: "Studio opens apps built with Next.js or Vite, and this one uses neither.",
  noReact: "Studio opens React apps, and this one doesn’t use React.",
  noVersions: "Studio needs the exact versions of this app’s packages. Ask the developer to commit package-lock.json, then choose Re-sync in Settings.",
  unreadableVersions: "Studio can’t read this app’s package-lock.json. Ask the developer to install the packages again and commit the file, then choose Re-sync in Settings.",
  oldVersions: "This app’s package-lock.json is missing packages the app needs. Ask the developer to install them again and commit the file, then choose Re-sync in Settings.",
  tooManyPackages: "This app uses more packages than Studio can install. Import a smaller app folder.",
  tooLarge: "This project is larger than Studio can open. Import a smaller app folder.",
} as const;
