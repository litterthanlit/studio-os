import { Tag } from "@shop/ui";
import ms from "ms";
import oldMs from "old-ms";

export default function App() {
  return <main><h1>Ready in {ms(60000, { long: true })}</h1><Tag>{oldMs(1000)}</Tag></main>;
}
