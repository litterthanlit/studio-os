import type { Metadata } from "next";
import { Preloader } from "@/components/marketing/preloader";
import { ScrollReveal } from "@/components/marketing/scroll-reveal";

export const metadata: Metadata = {
  title: { absolute: "Studio OS" },
};

export default function MarketingLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <Preloader />
      <ScrollReveal />
      {children}
    </>
  );
}
