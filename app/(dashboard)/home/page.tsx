import type { Metadata } from "next";
import { connection } from "next/server";
import { HomeClient } from "./home-client";

export const metadata: Metadata = {
  title: "Home — Studio OS",
};

export default async function HomePage() {
  await connection();
  return <HomeClient cloudEnabled={process.env.STUDIO_CLOUD_ENABLED === "1"} />;
}
