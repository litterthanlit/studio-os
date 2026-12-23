import { createRoot } from "react-dom/client";
import type { Bridge } from "../shared";
import { App } from "./app";

createRoot(document.getElementById("root")!).render(<App studio={(window as Window & { studio: Bridge }).studio} />);
