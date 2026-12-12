import { redirect } from "next/navigation";

export const metadata = {
  title: "Projects — Studio OS",
};

export default function Page() {
  redirect("/home");
}
