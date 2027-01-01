import type { Metadata } from "next";
import localFont from "next/font/local";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { GeistPixelCircle } from "geist/font/pixel";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { Preloader } from "@/components/preloader";
import { introScript } from "@/lib/intro";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { StudioConvexProvider } from "./convex-provider";

// Drawn in fonts/studio-serif. Edit the drawings and rebuild, never this file.
const studioSerif = localFont({
  src: "./fonts/StudioSerif.woff2",
  weight: "400 700",
  variable: "--font-studio-serif",
  adjustFontFallback: "Times New Roman",
});

const title = "Studio OS · Build software, visually";
const description =
  "Point at a part of the web app running on your computer and ask your coding agent for three ideas. Try them in place and keep the one that looks right.";

// Other apps keep a link preview by its address. Raise the number when the picture changes, so they fetch it again.
const preview = "/og-image.png?v=3";

export const metadata: Metadata = {
  title: {
    default: "Studio OS",
    template: "%s | Studio OS",
  },
  description,
  keywords: ["design with a coding agent", "visual software builder", "Claude Code", "Codex", "Cursor", "Studio OS"],
  metadataBase: new URL("https://studio-os.io"),
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "any" },
      { url: "/icon-192.png", type: "image/png", sizes: "192x192" },
      { url: "/icon-512.png", type: "image/png", sizes: "512x512" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
    shortcut: ["/favicon.ico"],
  },
  openGraph: {
    type: "website",
    url: "https://studio-os.io",
    title,
    description,
    siteName: "Studio OS",
    images: [
      {
        url: preview,
        width: 1200,
        height: 630,
        alt: "Build software, visually. With the coding agent you already love.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    images: [preview],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable} ${GeistPixelCircle.variable} ${studioSerif.variable} h-full`}
    >
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        {/* Runtime stylesheet avoids build-time font fetches while keeping the V3.1 mono stack available everywhere. */}
        <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&display=swap" rel="stylesheet" />
        {/* Prevent flash of wrong theme — runs before React hydrates */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){var t=localStorage.getItem('theme')||'light';document.documentElement.setAttribute('data-theme',t);})();`,
          }}
        />
        <script dangerouslySetInnerHTML={{ __html: introScript }} />
      </head>
      <body className={`${GeistSans.className} h-full`} suppressHydrationWarning>
        <StudioConvexProvider>
          <ThemeProvider>
            <Preloader>
              <div className="h-full">{children}</div>
            </Preloader>
            <SpeedInsights />
          </ThemeProvider>
        </StudioConvexProvider>
      </body>
    </html>
  );
}
