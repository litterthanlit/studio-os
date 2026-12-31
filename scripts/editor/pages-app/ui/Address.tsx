export function Address({ city = "Porto" }: { city?: string }) {
  return <address style={{ fontStyle: "normal", padding: 32 }}><h2>Where we deliver</h2>{city}</address>;
}
