import { Shell } from "../ui/Shell";

export default function Home() {
  return <Shell>
    <h1 style={{ fontSize: 96, lineHeight: 1, margin: 0, maxWidth: 900, fontWeight: 400 }}>First pick of the spring.</h1>
    <p style={{ fontSize: 22, maxWidth: 520, lineHeight: 1.5 }}>Small lots of green tea, packed the week they are picked.</p>
    <div style={{ height: 300, marginTop: 40, borderRadius: 24, background: "linear-gradient(120deg, #c9d8b4, #6f9169 60%, #2f5143)" }} />
  </Shell>;
}
