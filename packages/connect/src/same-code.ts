import { parse, type ParserPlugin } from "@babel/parser";

const STYLES = /\.(css|scss|less|pcss|postcss)$/i;
const SCRIPTS = /\.([cm]?[jt]s|[jt]sx)$/i;

/** Whether a colon stands before a value, as in color: red. Before a block it can be part of a selector, as in a:hover. */
function isValue(told: string[], index: number): boolean {
  let first = index;
  for (let depth = 0; first > 0; first--) {
    const each = told[first - 1]!;
    if (each === ")") depth++;
    // :is(.a :hover) holds a selector, and (width: 1px) doesn't.
    else if (each === "(" && --depth < 0) return told[first - 3] !== ":";
    else if (!depth && /^[{};]$/.test(each)) break;
  }
  const start = told.slice(first, index).filter((each) => each !== " " && !each.startsWith("/*"));
  // Such as @apply hover:flex. In Less, @name: red is a value.
  if (start[0]?.startsWith("@") && start.length > 2) return false;
  for (let at = index, depth = 0; at < told.length; at++) {
    const each = told[at]!;
    if (each === "(") depth++;
    // Inside brackets that started earlier, as in @media (width: 1px).
    if (each === ")" && --depth < 0) return true;
    if (!depth && each === "{") return false;
    if (!depth && (each === ";" || each === "}")) return true;
  }
  return true;
}

/** One stylesheet as a list of what it says, or nothing if it can't be read for certain. */
function styles(text: string, lineComments: boolean): string | null {
  // Where a name is put together from parts, a space can split it in two.
  if (/[#@]\{/.test(text)) return null;
  const told: string[] = [];
  const token = /\/\*[^]*?\*\/|(\/\/[^\n]*)|("(?:\\[^]|[^"\\\n])*"|'(?:\\[^]|[^'\\\n])*')|url\(\s*[^"'\s)](?:\\[^]|[^)\\])*\)|([ \t\r\n\f]+)|[{}()[\];:,>!]|(?:\\[0-9a-f]{1,6}[ \t\r\n\f]?|\\[^]|[^ \t\r\n\f"'{}()[\];:,>!/\\])+|[^]/giy;
  for (let found = token.exec(text); found; found = token.exec(text)) {
    const [whole, line, quoted, space] = found;
    let each = whole;
    if (line && !lineComments) { each = "/"; token.lastIndex = found.index + 1; }
    if (each === '"' || each === "'") return null;
    // Only @charset cares which quotes it has.
    if (quoted && !/["'\\]/.test(quoted.slice(1, -1)) && !/^@charset$/i.test(told.at(-2) ?? "")) each = `"${quoted.slice(1, -1)}"`;
    told.push(space ? " " : each);
  }
  const words = told.filter((each, index) => {
    if (each !== " ") return true;
    const [before, after] = [told[index - 1] ?? "", told[index + 1] ?? ""];
    if (/^[>!]$/.test(before) && /^[>=]/.test(after)) return true;
    if (before === ":" && !isValue(told, index)) return true;
    return !(/^([{}(;:,>!]|)$/.test(before) || /^([{});,>!]|)$/.test(after));
  });
  // The last semicolon in a block says nothing.
  return JSON.stringify(words.filter((each, index) => each !== ";" || (words[index + 1] ?? "}") !== "}"));
}

/** One script as a tree of what it says, with every comment, or nothing if it can't be read. */
function script(text: string, file: string): string | null {
  const plugins: ParserPlugin[] = ["typescript", "decorators", ...(/\.[cm]?ts$/i.test(file) ? [] : ["jsx" as const])];
  try {
    const { program, tokens } = parse(text, { sourceType: "unambiguous", plugins, attachComment: false, allowReturnOutsideFunction: true, tokens: true });
    // Some comments are about the code right after them. The marks a formatter adds or drops don't count.
    let place = 0;
    const comments = (tokens as Array<{ type: string | { label: string }; value: string }>).flatMap(({ type, value }) => {
      if (typeof type === "string") return [[type, value.trimEnd(), place]];
      if (!/^([,;()]|jsxText)$/.test(type.label)) place++;
      return [];
    });
    return JSON.stringify([program, comments], function (key, value) {
      if (/^(start|end|loc|range)$/.test(key)) return undefined;
      // How a number or a pattern is written stays. Quotes, brackets and trailing commas don't count.
      if (key === "extra") return /Numeric|BigInt|Decimal/.test(this.type) ? value.raw : undefined;
      // As it is written, because &#32; is a space that stays.
      if (this.type === "JSXText" && key === "value") return jsxText(this.extra.raw);
      if (key === "children" && Array.isArray(value)) return value.filter((child) => child.type !== "JSXText" || jsxText(child.extra.raw));
      // (f) = () => {} leaves the function without a name.
      if (this.type === "AssignmentExpression" && key === "left" && value.extra?.parenthesized) return [value];
      return value;
    });
  } catch {
    return null;
  }
}

/** What a page shows of text in JSX. Line breaks and the space around them are only layout. */
const jsxText = (text: string) => (/\n/.test(text)
  ? text.split(/\r?\n/).map((line, index, all) => line.replace(index ? /^[ \t]+/ : /^$/, "").replace(index < all.length - 1 ? /[ \t]+$/ : /$^/, "")).filter(Boolean).join(" ")
  : text);

/**
 * Whether two versions of a file say exactly the same and only their layout differs, as after a formatter.
 * Every word, number, letter case, space in a string and comment has to match. When it isn't certain, they are different.
 */
export function sameCode(file: string, a: Buffer, b: Buffer): boolean {
  const [one, other] = [a, b].map((content) => {
    const text = content.toString("utf8");
    if (!Buffer.from(text).equals(content)) return null;
    return STYLES.test(file) ? styles(text, !/\.css$/i.test(file)) : SCRIPTS.test(file) ? script(text, file) : null;
  });
  return Boolean(one) && one === other;
}
