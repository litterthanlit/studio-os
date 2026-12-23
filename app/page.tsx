import type { Metadata } from "next";
import { CursorSite } from "@/components/marketing-cursor/cursor-site";

export const metadata: Metadata = {
  title: { absolute: "Studio OS · Build software, visually" },
  alternates: { canonical: "/" },
};

export default function HomePage() {
  return <CursorSite />;
}
