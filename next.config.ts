import type { NextConfig } from "next";
import { PHASE_PRODUCTION_SERVER } from "next/constants";
import { buildHelper } from "./scripts/build-helper";
import { buildEditorRunner } from "./lib/cloud/runner/tools/editor-pack";

const distDir = process.env.NEXT_DIST_DIR?.trim();

const nextConfig: NextConfig = {
  distDir: distDir || ".next",
  // @react-pdf/renderer requires transpilation in Next.js App Router
  transpilePackages: ["@react-pdf/renderer"],
  // Vercel runs glibc Linux; sharp's musl (Alpine) binaries are dead weight in every function using sharp.
  outputFileTracingIncludes: {
    "/cloud/editor": ["./prototypes/matter-editor/*.css"],
    "/api/cloud/editor": ["./build/editor-runner.mjs", "./build/yarn-packages.mjs", "./lib/cloud/runner/tools/editor/package*.json",
      "./lib/cloud/runner/tools/editor/install.mjs", "./lib/cloud/runner/tools/editor/packages.mjs"],
    "/api/cloud": ["./lib/cloud/runner/capture.mjs", "./lib/cloud/runner/tools/*", "./lib/cloud/layout-live/extract.mjs", "./packages/instrument/src/page/runtime.ts", "./packages/instrument/src/page/still.ts"],
  },
  outputFileTracingExcludes: {
    "*": ["node_modules/@img/sharp-libvips-linuxmusl-*/**", "node_modules/@img/sharp-linuxmusl-*/**"],
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "picsum.photos",
      },
      {
        protocol: "https",
        hostname: "*.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "*.are.na",
        pathname: "/**",
      },
      // Pinterest CDN
      {
        protocol: "https",
        hostname: "i.pinimg.com",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "*.pinimg.com",
        pathname: "/**",
      },
      // Pinterest board thumbnails
      {
        protocol: "https",
        hostname: "s.pinimg.com",
        pathname: "/**",
      },
      // Lummi AI stock images
      {
        protocol: "https",
        hostname: "*.lummi.ai",
        pathname: "/**",
      },
      {
        protocol: "https",
        hostname: "images.lummi.ai",
        pathname: "/**",
      },
    ],
  },
  async headers() {
    const isProd = process.env.NODE_ENV === "production";
    const embedFrameAncestors = [
      "vscode-webview:",
      "vscode-file:",
      "https://*.vscode-cdn.net",
      "https://*.cursor.sh",
      "https://*.antigravity.google",
      "https://claude.ai",
      "https://*.claudemcpcontent.com",
      "https://chatgpt.com",
      "https://*.web-sandbox.oaiusercontent.com",
      ...(isProd ? [] : ["http://localhost:*", "http://127.0.0.1:*"]),
    ].join(" ");

    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
      {
        // /embed/* must be frameable by IDE webviews and MCP App hosts; the exact editor exception follows.
        source: "/((?!embed/|embed$).*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
      {
        // /published/:id sets its own sandboxed CSP; /embed/* uses the host allowlist below.
        source: "/((?!published/|published$|embed/|embed$).*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
        ],
      },
      {
        // A component runs here in a page written into its frame. Nothing may take that frame to another address.
        source: "/cloud/editor",
        headers: [
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'; frame-src 'none'" },
        ],
      },
      {
        source: "/embed/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors ${embedFrameAncestors}` },
        ],
      },
    ];
  },
};

export default async function config(phase: string): Promise<NextConfig> {
  // A running server uses what the build packed. It may have a read-only disk and no development packages.
  if (phase === PHASE_PRODUCTION_SERVER) return nextConfig;
  await buildEditorRunner(process.cwd());
  const build = await buildHelper(process.cwd());
  return {
    ...nextConfig,
    env: { STUDIO_HELPER_BUILD: build },
    // A command copied before the last deploy still finds a helper.
    rewrites: async () => ({
      beforeFiles: [], afterFiles: [], fallback: [{ source: "/helper/:build([0-9a-f]{12}).tgz", destination: `/helper/${build}.tgz` }],
    }),
  };
}
