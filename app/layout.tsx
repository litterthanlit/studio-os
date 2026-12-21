import type { Metadata } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { GeistPixelCircle } from "geist/font/pixel";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/noto-serif/latin-400.css";
import "@fontsource/noto-serif/latin-500.css";
import "@fontsource/noto-serif/latin-600.css";
import "@fontsource/noto-serif/latin-700.css";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { Preloader } from "@/components/preloader";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { StudioConvexProvider } from "./convex-provider";

export const metadata: Metadata = {
  title: "Studio OS",
  description:
    "Studio OS is the all-in-one workspace built for creative professionals. Manage projects, assets, clients, and your entire studio — beautifully.",
  keywords: [
    "studio management",
    "creative studio software",
    "designer workspace",
    "project management for designers",
    "creative operating system",
    "studio OS",
  ],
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
    title: "Studio OS — The Operating System for Creative Studios",
    description:
      "The all-in-one workspace built for creative professionals. Manage projects, assets, clients, and your entire studio — beautifully.",
    siteName: "Studio OS",
    images: [
      {
        url: "/og-image.png",
        width: 1200,
        height: 630,
        alt: "Studio OS — The Operating System for Creative Studios",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Studio OS — The Operating System for Creative Studios",
    description:
      "The all-in-one workspace built for creative professionals. Manage projects, assets, clients, and your entire studio — beautifully.",
    images: ["/og-image.png"],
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
      className={`${GeistSans.variable} ${GeistMono.variable} ${GeistPixelCircle.variable} h-full`}
    >
      <body className={`${GeistSans.className} h-full`} suppressHydrationWarning>
        <StudioConvexProvider>
          <ThemeProvider>
            <Preloader>
              <div className="h-full">{children}</div>
            </Preloader>
            {process.env.VERCEL === "1" && <SpeedInsights />}
          </ThemeProvider>
        </StudioConvexProvider>
      </body>
    </html>
  );
}
