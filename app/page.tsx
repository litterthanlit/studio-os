import type { Metadata } from "next";
import { SplitSite } from "@/components/marketing-split/split-site";

export const metadata: Metadata = {
  title: { absolute: "Studio OS" },
  description:
    "Studio OS turns a moodboard into a design system, a canvas and code you own.",
};

export default function HomePage() {
  return <SplitSite />;
}
