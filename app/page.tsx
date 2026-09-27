import type { Metadata } from "next";
import { CursorSite } from "@/components/marketing-cursor/cursor-site";

export const metadata: Metadata = {
  title: { absolute: "Studio OS" },
  description:
    "References to taste to canvas to code — a single Studio OS story.",
};

export default function HomePage() {
  return <CursorSite />;
}
