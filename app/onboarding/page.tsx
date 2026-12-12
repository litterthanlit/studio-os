import { redirect } from "next/navigation";

export default function OnboardingPage() {
  redirect("/auth/login?next=%2Fcanvas%3Fproject%3Dstarter-canvas");
}
