import type { QaSession } from "./session";

export type QaCheck = (ok: boolean, label: string) => void;

export type QaFlow = {
  name: string;
  run: (session: QaSession, check: QaCheck) => Promise<void>;
};
