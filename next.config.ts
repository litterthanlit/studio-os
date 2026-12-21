import type { NextConfig } from "next";

const distDir = process.env.NEXT_DIST_DIR?.trim();

// Both routes can start a build, including in-process MCP dispatch.
const sandboxTools = [
  "./lib/components/live-component-{preview,workspace,adapter,types}.ts",
  "./lib/components/analyzer/{types,posix-path,virtual-repo-fs,css-context-analyzer,ts-component-analyzer}.ts",
  "./scripts/cold-preview/{workspace,hosted-worker,styles,locks}.mjs",
  "./scripts/cold-preview/toolchain/package*.json",
];

const nextConfig: NextConfig = {
  distDir: distDir || ".next",
  // The floating dev badge intercepts the Select tool on narrow canvases.
  devIndicators: false,
  // @react-pdf/renderer requires transpilation in Next.js App Router
  transpilePackages: ["@react-pdf/renderer"],
  // Native binaries/addons used by the Node-only isolated component preview route.
  serverExternalPackages: [
    "@vercel/sandbox",
    "esbuild",
    "typescript",
    "postcss",
    "@tailwindcss/postcss",
    "@tailwindcss/oxide",
    "lightningcss",
  ],
  // Vercel runs glibc Linux; sharp's musl (Alpine) binaries are dead weight in every function using sharp.
  // Only the component route reads these recipes dynamically. Checkout files and
  // Chromium come from the runtime, outside the Studio OS source tree.
  outputFileTracingIncludes: {
    "/api/mcp": sandboxTools,
    "/api/agent/components/preview": sandboxTools,
    "/api/agent/components": [
      ...sandboxTools,
      "./tests/live-component-verifier/fixtures/*/*.json",
      "./tests/live-component-verifier/fixtures/*/decisions/*.json",
    ],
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
        // /embed/* must be frameable by IDE webviews and MCP App hosts; all other routes remain DENY.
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
        source: "/embed/:path*",
        headers: [
          { key: "Content-Security-Policy", value: `frame-ancestors ${embedFrameAncestors}` },
        ],
      },
    ];
  },
};

export default nextConfig;
