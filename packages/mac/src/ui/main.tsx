import { createRoot } from "react-dom/client";
import type { Bridge } from "../shared";
import { App } from "./app";

declare const studio: Bridge;

createRoot(document.getElementById("root")!).render(<App studio={studio} />);
