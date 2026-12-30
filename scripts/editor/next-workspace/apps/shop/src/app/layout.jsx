import { Inter } from "next/font/google";
import "./globals.css";

const body = Inter({ subsets: ["latin"], axes: ["opsz"], variable: "--font-body" });

export default function Layout({ children }) {
  return <html lang="en" className={body.variable}><body>{children}</body></html>;
}
