// What an app's dev script starts. The editor builds the page with Vite by itself and never runs this script,
// so all it needs to know is which framework the app uses. Play runs the script's tool, and has a stricter rule in plan.ts.
type Scripts = Record<string, string | undefined>;
export type Start = { framework: "next" | "vite"; /** The rest of the script, in the owner's words. Values of settings are left out. */ skipped: string[] };

const QUOTED = /"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]/g;
/** One command as a shell would split it. Quoted text stays together, and quotes inside it stay too. */
const raw = (command: string) => command.match(/(?:[^\s"'\\]|"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S])+/g) ?? [];
const unquoted = (word: string) => word.replace(QUOTED, it => it[0] === "'" ? it.slice(1, -1) : it[0] === "\\" ? it[1] : it.slice(1, -1).replace(/\\(["\\$`])/g, "$1"));
const words = (command: string) => raw(command).map(unquoted);
/** The commands of a script, whether they run one after another or side by side. */
function commands(script: string) {
  const found = [""];
  for (const [it] of script.matchAll(/"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|&&|\|\||[&|;\n]|[^"'\\&|;\n]+|["'\\]/g))
    if (/^(?:&&|\|\||[&|;\n])$/.test(it)) found.push("");
    // A quote that never ends. No shell would run this.
    else if (/^["'\\]$/.test(it)) return [];
    else found[found.length - 1] += it;
  return found.map(it => it.trim()).filter(Boolean);
}

const SETTING = /^([A-Za-z_]\w*)=/;
/** Shows the name of a setting or a flag, never its value, also inside a quoted command. */
const settingless = (command: string): string => raw(command).map(word => {
  const text = unquoted(word), name = /^[^\s=]+(?==)/.exec(text)?.[0];
  return name !== undefined ? name + "=…" : text !== word && /\s/.test(text) ? `"${settingless(text)}"` : word.replace(/:\/\/[^/\s@]+@/, "://…@");
}).join(" ");
const RUN = /^(?:npm|pnpm|yarn|bun)$/, EXEC = /^(?:npx|bunx|pnpx)$/, SEVERAL = /^(?:run-p|run-s|npm-run-all2?)$/;
/** These take the next word as their value, in `next dev`, `vite` or `concurrently`. */
const TAKES = /^(?:-p|--port|-H|--hostname|--host|-l|--logLevel|-m|--mode|--base|-f|--filter|--experimental-[\w-]+-(?:key|cert|ca)|-n|--names|-c|--prefix-colors|--prefix|--success|--kill-signal|--restart-tries|--restart-after)$/;

/** What is left of a command's words without its flags and their values. */
const plain = (args: string[]) => args.filter((it, i) => !it.startsWith("-") && !TAKES.test(args[i - 1] ?? ""));
const elsewhere = (args: string[]) => plain(args).some(it => it !== "." && it !== "./");

/** Plenty for a real app. Scripts that call each other, or never end, could keep the server busy. */
const MOST = 10_000, LONGEST = 2_000, SHOWN = 200;
const short = (text: string) => text.length > SHOWN ? text.slice(0, SHOWN - 1) + "…" : text;

/** The names that `dev:*` stands for. */
function matching(scripts: Scripts, pattern: string, budget: { left: number }) {
  if (!pattern.includes("*")) return [pattern];
  const names = Object.keys(scripts);
  budget.left -= names.length;
  if (budget.left < 0 || pattern.split(/\*+/).length > 3) return [pattern];
  const named = new RegExp("^" + pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*+/g, stars => stars === "*" ? "[^:]*" : ".*") + "$");
  const found = names.filter(name => name.length <= SHOWN && named.test(name));
  return found.length ? found : [pattern];
}

export function startOf(scripts: Scripts, script = scripts.dev ?? "", budget = { left: MOST }): Start | undefined {
  budget.left -= script.length + 50;
  if (script.length > LONGEST || budget.left < 0) return undefined;
  let framework: Start["framework"] | undefined;
  const skipped: string[] = [];
  const take = (found: Start | undefined, text: string) => {
    if (found && (!framework || framework === found.framework)) {
      framework = found.framework;
      skipped.push(...found.skipped);
    } else skipped.push(short(settingless(text)));
  };
  for (const command of commands(script)) {
    const list = words(command), set: string[] = [];
    while (list.length && (SETTING.test(list[0]) || /^cross-env(?:-shell)?$/.test(list[0]))) set.push(...SETTING.exec(list.shift()!)?.slice(1, 2) ?? []);
    if (EXEC.test(list[0] ?? "") || (RUN.test(list[0] ?? "") && /^(?:exec|dlx|x)$/.test(list[1] ?? ""))) {
      list.splice(0, EXEC.test(list[0]) ? 1 : 2);
      while (/^(?:--|-y|--yes|--bun|--no-install)$/.test(list[0] ?? "")) list.shift();
    }
    const [tool, ...args] = list;
    // What comes next starts in another folder.
    if (!framework && /^(?:cd|pushd)$/.test(tool ?? "") && elsewhere(args)) return undefined;
    const settings = set.map(name => name + "=…");
    if (tool === "next" && args[0] === "dev" && !elsewhere(args.slice(1))) {
      take({ framework: "next", skipped: settings }, command);
    } else if (tool === "vite" && !args.some(it => /^(?:-c|--config)(?:=|$)/.test(it)) &&
        !elsewhere(/^(?:dev|serve)$/.test(args[0] ?? "") ? args.slice(1) : args)) {
      take({ framework: "vite", skipped: settings }, command);
    } else if (tool === "concurrently") {
      for (const it of plain(args)) take(startOf({ ...scripts, dev: undefined }, it.replace(/^(npm|pnpm|yarn|bun):/, "$1 run "), budget), it);
      skipped.push(...settings);
    } else if (SEVERAL.test(tool ?? "")) {
      // Here -p, -l, -n and -c are switches.
      for (const it of args.filter((it, i) => !it.startsWith("-") && !/^--(?:max-parallel|npm-path)$/.test(args[i - 1] ?? "")))
        for (const name of matching(scripts, it, budget)) take(startOf(scripts, scripts[name] ?? "", budget), name);
      skipped.push(...settings);
    } else if (RUN.test(tool ?? "")) {
      const name = plain(args).find(it => it !== "run");
      const inner = name !== undefined && !args.some(it => /^(?:-C|--dir|--cwd|--filter|-F|-w|--workspace|--prefix|-r|--recursive)(?:=|$)/.test(it)) ? scripts[name] : undefined;
      // What follows the name goes to the end of that script.
      const more = args.slice(args.indexOf(name!) + 1).filter(it => it !== "--").map(it => " '" + it.replaceAll("'", "'\\''") + "'").join("");
      const found = inner === undefined ? undefined : startOf(scripts, inner + more, budget);
      take(found && { ...found, skipped: [...found.skipped, ...settings] }, command);
    } else take(undefined, command);
  }
  return framework && budget.left >= 0 ? { framework, skipped: [...new Set(skipped)] } : undefined;
}
