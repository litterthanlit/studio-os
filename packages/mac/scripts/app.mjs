// What the finished app is meant to be. package.mjs makes it so and check.mjs holds it to that.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FuseV1Options } from "@electron/fuses";

export const MAC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export const NAME = "Studio OS";
export const BUNDLE_ID = "io.studio-os.mac";
export const CATEGORY = "public.app-category.developer-tools";
export const ARCHS = ["arm64", "x64"];
export const VERSION = JSON.parse(readFileSync(path.join(MAC, "package.json"), "utf8")).version;
export const ELECTRON = createRequire(import.meta.url)("electron/package.json").version;

/** What macOS shows when the person's own app, inside Studio's window, asks for something. */
export const USAGE = {
  NSCameraUsageDescription: "Your app is asking to use the camera.",
  NSMicrophoneUsageDescription: "Your app is asking to use the microphone.",
  NSLocationUsageDescription: "Your app is asking to know where you are.",
  NSLocationWhenInUseUsageDescription: "Your app is asking to know where you are.",
  NSLocalNetworkUsageDescription: "Your app runs on this computer and may talk to other devices on your network.",
  NSAudioCaptureUsageDescription: "Your app is asking to record sound.",
  NSBluetoothAlwaysUsageDescription: "Your app is asking to use Bluetooth.",
  NSBluetoothPeripheralUsageDescription: "Your app is asking to use Bluetooth.",
};

/** Plain http is for this computer only. */
export const TRANSPORT = {
  NSAllowsLocalNetworking: true,
  NSExceptionDomains: {
    localhost: { NSExceptionAllowsInsecureHTTPLoads: true, NSIncludesSubdomains: true },
    "127.0.0.1": { NSExceptionAllowsInsecureHTTPLoads: true },
  },
};

export const FUSES = {
  [FuseV1Options.RunAsNode]: false,
  // Off: it keeps a key in the Keychain that an ad-hoc signed app must ask for again after every build.
  [FuseV1Options.EnableCookieEncryption]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  // Every page comes from the network or from the app's own scheme.
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  // The last two are as Electron ships them.
  [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,
  [FuseV1Options.WasmTrapHandlers]: true,
};
