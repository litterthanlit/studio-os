import { Shell } from "../../ui/Shell";

export default function Wholesale() {
  return <Shell>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 80 }}>
      <h1 style={{ fontSize: 72, lineHeight: 1.05, margin: 0, fontWeight: 400 }}>Tea for your counter</h1>
      <div style={{ background: "#2f5143", color: "#f6f3ec", borderRadius: 24, padding: 48, fontSize: 22, lineHeight: 1.6 }}>
        <p style={{ marginTop: 0 }}>From two kilos. Delivered on Tuesdays.</p>
        <p>We grind matcha to order and bring the tins back.</p>
      </div>
    </div>
  </Shell>;
}
