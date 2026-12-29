const TYPE = /^(?:float|[biu]?vec[234]|mat[234](?:x[234])?|[iu]?sampler\w+)$/;
// What can stand before another name. In a sentence almost anything can.
const LEADS = /^(?:const|uniform|varying|attribute|in|out|inout|flat|smooth|noperspective|centroid|invariant|precise|highp|mediump|lowp|precision|struct|buffer|void|bool|u?int|return|else|case)$/;
const DIRECTIVE = /^[ \t]*#[ \t]*(?:version|extension|include|define|undef|if|ifdef|ifndef|elif|else|endif|pragma|error|line)\b(?:[^\n\\]|\\[\s\S])*/gm;

/** The text without its comments when all of it reads as shader code. `certain` when it could be nothing else:
 * `scale.x *= 2.0;` is only a shader if the module says so. A null character stands for a value from the app. */
export function readGlsl(source: string): { text: string; certain: boolean } | undefined {
  const text = source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g, " ");
  const code = text.replace(DIRECTIVE, " ");
  if (!/[;}]/.test(code) || /[^\0-\x7e]|['"`@]/.test(code)) return;
  const tokens = code.match(/[A-Za-z_]\w*|\.?\d[\w.]*|\S/g) ?? [];
  const named = (token = "") => /^[A-Za-z_]/.test(token);
  let certain = false, sets = false, builtin = false, choice = false, assigned = false;
  for (let i = 0; i < tokens.length; i++) {
    const [token, next, after] = [tokens[i], tokens[i + 1], tokens[i + 2]];
    if (/^[;{}]$/.test(token)) sets = builtin = choice = false;
    if (token === "?" || token === "case" || token === "default") choice = true;
    if (token === ":" && !choice) return;
    if (token === "=") sets = assigned = true;
    if (token.startsWith("gl_")) builtin = true;
    certain ||= (sets && builtin) || (token === "discard" && next === ";") ||
      (TYPE.test(token) && (named(next) || next === "\0" || (next === "(" && token !== "float")));
    if (!named(next)) continue;
    if (/^\.?\d/.test(token)) return;
    if (!named(token) || TYPE.test(token) || LEADS.test(token)) {
      certain ||= (token === "void" && next === "main") || (token === "precision" && LEADS.test(next));
      continue;
    }
    // Two names in a row are a declaration with the shader's own type, or a sentence.
    const before = tokens[i - 1];
    if ((before && named(before) && !LEADS.test(before)) || before === "." || !after || !/^[=;,()[]$/.test(after) ||
      TYPE.test(next) || next.startsWith("gl_")) return;
  }
  if (certain || assigned) return { text, certain };
}
