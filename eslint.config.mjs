import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import studioOsPlugin from "./scripts/eslint-plugin-studio-os.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-app/**",
    ".next-build-verify/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".claude/**",
    "packages/*/dist/**",
  ]),
  // eslint-config-next@16.4.6 upgrades eslint-plugin-react-hooks to 7.1.1, which promotes
  // React Compiler rules to errors across existing code. Keep them visible as warnings
  // rather than blocking the critical Next.js 16.4.6 security upgrade.
  {
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/use-memo": "warn",
      "react-hooks/preserve-manual-memoization": "warn",
    },
  },
  {
    files: ["app/**/*.{ts,tsx,js,jsx}", "lib/**/*.{ts,tsx,js,jsx}", "components/**/*.{ts,tsx,js,jsx}"],
    plugins: {
      "studio-os": studioOsPlugin,
    },
    rules: {
      "studio-os/no-active-artboard-id": "error",
      "studio-os/no-direct-pagetree-access": "error",
    },
  },
  {
    files: ["app/**/*.{ts,tsx,js,jsx}", "components/**/*.{ts,tsx,js,jsx}"],
    plugins: {
      "studio-os": studioOsPlugin,
    },
    rules: {
      "studio-os/no-banned-editor-classes": "error",
    },
  },
  {
    files: [
      "app/canvas-v1/**/*.{ts,tsx,js,jsx}",
      "app/(dashboard)/**/*.{ts,tsx,js,jsx}",
      "components/navigation/**/*.{ts,tsx,js,jsx}",
    ],
    plugins: {
      "studio-os": studioOsPlugin,
    },
    rules: {
      // Warn: about 80 legacy off-scale radii remain; they move to tokens file by file.
      "studio-os/no-off-scale-radius": "warn",
    },
  },
  {
    files: ["app/canvas-v1/**/*.{ts,tsx,js,jsx}"],
    plugins: {
      "studio-os": studioOsPlugin,
    },
    rules: {
      "studio-os/push-history-before-mutation": "error",
    },
  },
  {
    files: ["app/api/agent/**/*.{ts,tsx,js,jsx}"],
    plugins: {
      "studio-os": studioOsPlugin,
    },
    rules: {
      "studio-os/no-raw-req-json-in-agent-api": "error",
    },
  },
]);

export default eslintConfig;
