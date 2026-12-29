import type { Prop } from "@/lib/editor/source/props";
import styles from "./workshop.module.css";

export type Given = Record<string, unknown>;
const field = (name: string) => "value:" + name;

const fits = ({ kind, choices }: Prop, value: unknown) => kind === "other" || value === undefined ||
  (kind === "choice" ? choices!.some(c => c === value) : typeof value === { number: "number", text: "string", switch: "boolean" }[kind]);

/** What an agent suggested can miss what the code asks for, or not be in it. The owner sees it as it was sent. */
function asked(props: Prop[], given: Given): Prop[] {
  const known = new Set(props.map(p => p.name));
  const kinds = { number: "number", string: "text", boolean: "switch" } as Record<string, Prop["kind"]>;
  return [...props.map(p => fits(p, given[p.name]) ? p : { ...p, kind: "other" as const }), ...Object.entries(given).filter(([name]) => !known.has(name))
    .map(([name, value]) => ({ name, kind: kinds[typeof value] ?? "other", required: false } as Prop))];
}

/** JSON where it is meant as JSON. Anything else is the words themselves. */
function written(text: string): unknown {
  try { return JSON.parse(text); } catch (error) {
    if (/^\s*[[{"]/.test(text)) throw error;
    return text;
  }
}
const invalid = (text: string) => { try { written(text); return ""; } catch { return "Write a list or an object as JSON, for example [1, 2]."; } };

/** Only what was filled in. The component's own defaults cover the rest. */
export function readValues(form: HTMLFormElement, props: Prop[], given: Given): Given {
  const data = new FormData(form), values: Given = {};
  for (const { name, kind, choices } of asked(props, given)) {
    const text = String(data.get(field(name)) ?? "");
    if (!text.trim()) continue;
    values[name] = kind === "number" ? Number(text) : kind === "switch" ? text === "true"
      : kind === "choice" ? choices!.find(c => String(c) === text) : kind === "text" ? text : written(text);
  }
  return values;
}

function Field({ prop: { name, kind, choices, required, type }, value, disabled }: { prop: Prop; value: unknown; disabled: boolean }) {
  const text = value === undefined ? "" : typeof value === "object" || kind === "other" ? JSON.stringify(value) : String(value);
  // An icon or a type from elsewhere can't be written down here, so the owner may still run it without.
  const shared = { name: field(name), defaultValue: text, required: required && kind !== "other", disabled };
  return <label className={styles.value}>
    <span>{name}{type && <code>{type}</code>}</span>
    {kind === "choice" || kind === "switch" ? <select {...shared}>
      <option value="">{required ? "Choose" : "Not set"}</option>
      {kind === "switch" ? <><option value="true">On</option><option value="false">Off</option></>
        : choices!.map(c => <option key={String(c)}>{String(c)}</option>)}
    </select> : kind === "other"
      ? <textarea {...shared} rows={2} spellCheck={false} placeholder="Text or JSON" onChange={e => e.target.setCustomValidity(invalid(e.target.value))} />
      : <input {...shared} type={kind === "number" ? "number" : "text"} step={kind === "number" ? "any" : undefined} autoComplete="off" />}
  </label>;
}

/** The values a component needs before it can draw anything. */
export function Values({ props, given, disabled }: { props: Prop[]; given: Given; disabled: boolean }) {
  const all = asked(props, given);
  const first = all.filter(p => p.required || p.name in given);
  const rest = all.filter(p => !first.includes(p));
  const fields = (list: Prop[]) => list.map(p => <Field key={p.name} prop={p} value={given[p.name]} disabled={disabled} />);
  if (!all.length) return null;
  return <fieldset className={styles.values}>
    <legend>Values</legend>
    {first.length > 0 && <p>This component needs these to draw. They don’t change your code.</p>}
    {fields(first)}
    {rest.length > 0 && <details><summary>{first.length ? "More values" : "Optional values"}</summary>{fields(rest)}</details>}
  </fieldset>;
}
