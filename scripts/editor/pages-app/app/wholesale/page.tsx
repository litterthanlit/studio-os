import { Shell } from "../../ui/Shell";

const teas = ["Sencha", "Gyokuro", "Matcha", "Genmaicha", "Hojicha", "Kukicha", "Oolong", "Assam"];

export default function Wholesale() {
  return <Shell>
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 80 }}>
      <h1 style={{ fontSize: 72, lineHeight: 1.05, margin: 0, fontWeight: 400 }}>Tea for your counter</h1>
      <div style={{ background: "#2f5143", color: "#f6f3ec", borderRadius: 24, padding: 48, fontSize: 22, lineHeight: 1.6 }}>
        <p style={{ marginTop: 0 }}>From two kilos. Delivered on Tuesdays.</p>
        <p>We grind matcha to order and bring the tins back.</p>
      </div>
    </div>
    <ul style={{ margin: "80px 0 0", padding: 0, listStyle: "none", fontSize: 28 }}>
      {teas.map(tea => <li key={tea} style={{ borderTop: "1px solid", padding: "56px 0" }}>{tea}</li>)}
    </ul>
  </Shell>;
}
