import type { ReactNode } from "react";

const page = { minHeight: 900, background: "#f6f3ec", color: "#20312a", fontFamily: "Georgia, serif" };
const bar = { display: "flex", justifyContent: "space-between", padding: "28px 64px", fontSize: 18 };

export function Shell({ children }: { children: ReactNode }) {
  return <div style={page}>
    <nav style={bar}><b>Flora Tea</b><span>Shop &nbsp; Pricing &nbsp; Wholesale</span></nav>
    <main style={{ padding: "72px 64px" }}>{children}</main>
  </div>;
}
