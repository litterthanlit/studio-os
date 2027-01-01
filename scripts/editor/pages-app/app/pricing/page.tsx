import { Shell } from "../../ui/Shell";

const plans = [["Taster", "12", "Three teas, once"], ["Monthly", "24", "Five teas, every month"], ["Cellar", "60", "Twelve teas, each season"]];

export default function Pricing() {
  return <Shell>
    <h1 style={{ fontSize: 64, margin: 0, fontWeight: 400 }}>Pick your pace</h1>
    <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 24, marginTop: 56 }}>
      {plans.map(([name, price, note]) => <section key={name} style={{ background: "#fffdf8", borderRadius: 20, padding: 36 }}>
        <h2 style={{ margin: 0, fontSize: 24, fontWeight: 400 }}>{name}</h2>
        <p style={{ fontSize: 56, margin: "28px 0 8px" }}>${price}</p>
        <p style={{ margin: "0 0 36px" }}>{note}</p>
        <button style={{ background: "#2f5143", color: "white", border: 0, borderRadius: 999, padding: "14px 24px", fontSize: 16 }}>Choose {name}</button>
      </section>)}
    </div>
  </Shell>;
}
