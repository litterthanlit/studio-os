import { PROTOCOL, type Change, type FromPage, type ToPage } from "../protocol";

export type Reading = { asked: number; drawn: number };
type On = { [K in FromPage["type"]]?: (message: Extract<FromPage, { type: K }>) => void };

/** The line to the app's page. It opens again by itself when the page reloads. */
export function link(frame: HTMLIFrameElement, key: string, on: On) {
  let port: MessagePort | undefined;
  let seq = 0;
  const sent = new Map<number, number>();
  const answers = new Map<number, (message: FromPage) => void>();
  const readings: Reading[] = [];
  const say = (message: ToPage) => port?.postMessage(message);

  addEventListener("message", (event) => {
    if (event.source !== frame.contentWindow || event.data?.studio !== "here") return;
    if (event.data.protocol !== PROTOCOL) return on.problem?.({ type: "problem", message: "The app and the controls speak different versions. Reload the page." });
    const line = new MessageChannel();
    port?.close();
    port = line.port1;
    port.onmessage = (e) => hear(e.data as FromPage);
    // The page may be on an origin of its own, or on none at all, so the key says who is asking.
    frame.contentWindow!.postMessage({ studio: "open", key }, "*", [line.port2]);
  });

  function hear(message: FromPage) {
    if (message.type === "frame") {
      const asked = sent.get(message.seq);
      if (asked) readings.push({ asked, drawn: message.at });
      if (readings.length > 2000) readings.shift();
      for (const old of sent.keys()) if (old <= message.seq) sent.delete(old);
    }
    if ("seq" in message && answers.has(message.seq)) {
      answers.get(message.seq)!(message);
      answers.delete(message.seq);
    }
    (on[message.type] as ((m: FromPage) => void) | undefined)?.(message);
  }

  const ask = <K extends FromPage["type"]>(message: ToPage & { seq: number }) =>
    new Promise<Extract<FromPage, { type: K }> | undefined>((resolve) => {
      if (!port) return resolve(undefined);
      answers.set(message.seq, resolve as (m: FromPage) => void);
      setTimeout(() => answers.delete(message.seq) && resolve(undefined), 4000);
      say(message);
    });

  return {
    readings,
    set(changes: Change[], at: number) {
      seq += 1;
      sent.set(seq, at);
      say({ type: "set", seq, changes });
    },
    hand: (on: boolean) => say({ type: "hand", on }),
    probe: (group: Change[]) => ask<"probed">({ type: "probe", seq: (seq += 1), group }),
    picture: (width: number) => ask<"picture">({ type: "picture", seq: (seq += 1), width }),
  };
}
