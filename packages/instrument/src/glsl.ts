// Finds the numbers in shader code. The shader text keeps its shape: each number becomes a name of the same
// meaning, and the page declares those names as uniforms once the whole shader is known.

type Token = { at: number; end: number; text: string; type: "number" | "name" | "sign" };
/** `at` is where the digits start. A sign before them belongs to the number. */
export type Found = { at: number; start: number; end: number; name: string; inside: string };
/** Numbers that grow the product they share with `clock`, so `clock * number` is a phase. */
export type Phase = { clock: string; numbers: number[] };

const SHADER = /\bvoid\s+main\s*\(|\bgl_(?:Position|FragColor|FragCoord)\b|(?:^|\n)\s*(?:uniform|varying|attribute|precision)\s+\w|\b(?:float|vec[234]|mat[234])\s+\w+\s*\([^)]*\)\s*\{/;
export const isShader = (text: string) => SHADER.test(text) && /;/.test(text);

// Whether it really runs like one is watched in the page.
export const isClock = (name: string) => /time|clock|elapsed/i.test(name) && !/delta|diff|life|step|frame|scale|out|stamp|rate|speed/i.test(name);

export function readShader(source: string): { found: Found[]; phases: Phase[] } {
  const tokens = tokensOf(source);
  const found: Found[] = [];
  let depth = 0;
  let fn = "";
  let statement = 0;
  let loopEnd = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.text === "for") loopEnd = closing(tokens, i + 1);
    if (token.text === "{") {
      if (depth === 0) fn = functionBefore(tokens, i);
      depth += 1;
      statement = i + 1;
    } else if (token.text === "}") {
      depth -= 1;
      if (depth === 0) fn = "";
      statement = i + 1;
    } else if (token.text === ";") statement = i + 1;
    if (token.type !== "number" || !/[.eE]/.test(token.text)) continue;
    const head = tokens.slice(statement, i).map((t) => t.text);
    // A constant needs a value the compiler knows. Array sizes and layouts do too.
    if (head.includes("const") || head.includes("layout") || bracketed(tokens, i, statement)) continue;
    if (depth === 0 || i < loopEnd) continue;
    const signed = tokens[i - 1]?.text === "-" && !["name", "number"].includes(tokens[i - 2]?.type) && ![")", "]"].includes(tokens[i - 2]?.text);
    let [first, last] = [signed ? i - 1 : i, i];
    const start = tokens[first].at;
    // Brackets around a lone number are there for its sign, and must not change what it is called.
    while (tokens[first - 1]?.text === "(" && tokens[last + 1]?.text === ")" && tokens[first - 2]?.type !== "name") (first -= 1), (last += 1);
    found.push({ at: token.at, start, end: token.end, name: nameNear(tokens, first, last, statement), inside: fn });
  }
  return { found, phases: phasesOf(tokens, new Set(found.map((f) => f.at))) };
}

function tokensOf(source: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|^[ \t]*#(?:[^\n\\]|\\[\s\S])*|(\d+\.\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|\d+[eE][+-]?\d+|\d+u?)[fF]?|([A-Za-z_]\w*)|(\$\{)|([-+*/%<>=!&|^]=|&&|\|\||\+\+|--|[^\s])/gm;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
    if (match[3]) {
      // A value the app's own code puts in. Nothing inside belongs to the shader's text.
      const end = holeEnd(source, match.index);
      tokens.push({ at: match.index, end, text: "hole", type: "name" });
      pattern.lastIndex = end;
    } else if (match[1]) tokens.push({ at: match.index, end: match.index + match[0].length, text: match[0], type: "number" });
    else if (match[2]) tokens.push({ at: match.index, end: match.index + match[0].length, text: match[0], type: "name" });
    else if (match[4]) tokens.push({ at: match.index, end: match.index + match[0].length, text: match[0], type: "sign" });
  }
  return tokens;
}

function holeEnd(source: string, at: number) {
  let depth = 0;
  for (let i = at + 1; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}" && (depth -= 1) === 0) return i + 1;
  }
  return source.length;
}

function functionBefore(tokens: Token[], brace: number) {
  let i = brace - 1;
  if (tokens[i]?.text !== ")") return "";
  for (let depth = 0; i >= 0; i -= 1) {
    if (tokens[i].text === ")") depth += 1;
    else if (tokens[i].text === "(" && (depth -= 1) === 0) break;
  }
  return tokens[i - 1]?.text ?? "";
}

function bracketed(tokens: Token[], at: number, from: number) {
  let depth = 0;
  for (let i = at - 1; i >= from; i -= 1) {
    if (tokens[i].text === "]") depth += 1;
    else if (tokens[i].text === "[" && (depth -= 1) < 0) return true;
  }
  return false;
}

// What the statement sets, or the name the number is used with.
function nameNear(tokens: Token[], first: number, last: number, from: number) {
  for (let i = from; i < first; i += 1) if (/^[-+*/]?=$/.test(tokens[i + 1]?.text ?? "") && tokens[i].type === "name") return tokens[i].text;
  for (const at of [first - 2, last + 2, first - 1, last + 1]) if (tokens[at]?.type === "name") return tokens[at].text;
  return "";
}

function phasesOf(tokens: Token[], numbers: Set<number>): Phase[] {
  const phases: Phase[] = [];
  const taken = new Set<number>();
  for (let i = 0; i < tokens.length; i += 1) {
    if (taken.has(i) || tokens[i - 1]?.text === "*") continue;
    const factors: [number, number][] = [];
    let end = factorEnd(tokens, i);
    if (end < 0) continue;
    if (["/", "%"].includes(tokens[i - 1]?.text)) continue;
    factors.push([i, end]);
    while (tokens[end + 1]?.text === "*") {
      const next = factorEnd(tokens, end + 2);
      if (next < 0) break;
      factors.push([end + 2, next]);
      end = next;
    }
    if (factors.length < 2) continue;
    const held = factors.filter(([a, b]) => tokens.slice(a, b + 1).some((t) => numbers.has(t.at)));
    const names = factors.filter(([a, b]) => a === b && tokens[a].type === "name");
    if (held.length !== 1 || names.length === 0 || !straight(tokens, held[0], numbers)) continue;
    const clock = names.map(([at]) => tokens[at].text).find((name) => isClock(name));
    if (clock) phases.push({ clock, numbers: tokens.slice(held[0][0], held[0][1] + 1).filter((t) => numbers.has(t.at)).map((t) => t.at) });
    for (let k = i; k <= end; k += 1) if (tokens[k].text === "*") taken.add(k);
  }
  return phases;
}

function factorEnd(tokens: Token[], at: number): number {
  const token = tokens[at];
  if (!token) return -1;
  let end = at;
  if (token.text === "(") end = closing(tokens, at);
  else if (token.type === "sign") return -1;
  for (;;) {
    if (end < 0) return -1;
    if (tokens[end + 1]?.text === "(" && tokens[end].type === "name") end = closing(tokens, end + 1);
    else if (tokens[end + 1]?.text === "." && tokens[end + 2]?.type === "name") end += 2;
    else if (tokens[end + 1]?.text === "[") end = closing(tokens, end + 1);
    else return end;
  }
}

function closing(tokens: Token[], at: number) {
  const [open, close] = tokens[at].text === "(" ? ["(", ")"] : ["[", "]"];
  for (let i = at, depth = 0; i < tokens.length; i += 1) {
    if (tokens[i].text === open) depth += 1;
    else if (tokens[i].text === close && (depth -= 1) === 0) return i;
  }
  return -1;
}

// True when the factor grows in step with each of its numbers: a number, or a sum of numbers times plain names.
function straight(tokens: Token[], [a, b]: [number, number], numbers: Set<number>) {
  if (a === b) return true;
  if (tokens[a].text !== "(" || closing(tokens, a) !== b) return false;
  let held = 0;
  for (let i = a + 1; i < b; i += 1) {
    const { text, type } = tokens[i];
    if (["(", "?", "<", ">", "/"].includes(text)) return false;
    if (["+", "-"].includes(text)) held = 0;
    if (type === "number" && numbers.has(tokens[i].at) && (held += 1) > 1) return false;
  }
  return true;
}
