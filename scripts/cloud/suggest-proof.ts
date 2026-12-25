/** Which file Play suggests, judged only by the code that runs. Offline and without a browser. */
import assert from "node:assert/strict";
import { suggestDrawing } from "../../lib/cloud/adaptive/suggest";
import type { CloudSession } from "../../lib/cloud/types";

function suggest(sources: Record<string, string>) {
  const files = Object.fromEntries(Object.entries({
    "index.html": '<script type="module" src="/src/main.ts"></script>', ...sources,
  }).map(([path, source]) => [path, Buffer.from(source)]));
  const session = {
    rootPath: "", route: "/", scrollY: 0, availablePaths: Object.keys(files),
    plan: { command: "node node_modules/vite/bin/vite.js build" },
  } as unknown as CloudSession;
  return suggestDrawing(files, session);
}
/** The one module the entry loads is suggested only when it draws. */
const draws = (source: string, file = "src/art.ts") =>
  suggest({ "src/main.ts": 'import "./art";', [file]: source }) === file;

const drawing = "const radius = 3; context.arc(0, 0, radius);";
const notes = `// The shader writes gl_FragColor. Raise glow, radius, density and speed to taste.
/* fragmentShader: float glow = radius; gl_FragColor = vec4(glow); */
export const help = "Glow brightens gl_FragColor; radius, spread and hue shape it.";
export type Look = { fragmentShader: string; glow: number; radius: number; hue: number };`;

assert.equal(suggest({
  "src/main.ts": 'import "./notes"; import "./drawing";', "src/drawing.ts": drawing, "src/notes.ts": notes,
}), "src/drawing.ts", "Notes about a shader must not outrank the file that draws");
assert.equal(suggest({ "src/main.ts": 'import "./notes";', "src/notes.ts": notes }), undefined);

for (const [why, source] of Object.entries({
  "drawing call in a comment": "// context.arc(0, 0, radius)\nexport const a = 1;",
  "drawing call in a string": 'export const tip = "Call context.arc(0, 0, radius) to draw";',
  "drawing call in JSX text": "export const Tip = () => <p>Call context.arc(0, 0, radius) first</p>;",
  "shader word as a list": 'export const names = ["gl_FragColor", "gl_Position", "ShaderMaterial"];',
  "one-line snippet inside a sentence": 'export const tip = "Set gl_FragColor = vec4(glow, radius, 0.0, 1.0); to tint it";',
  "snippet that ends a sentence": 'export const tip = "Use gl_FragColor = vec4(glow);";',
  "labelled snippet": 'export const tip = "Tip: gl_FragColor = vec4(glow);";',
  "declaration inside a sentence": 'export const tip = "Try float radius = 0.4; for a softer glow.";',
  "function inside a sentence": 'export const tip = "Put it in void main() { } and the glow appears.";',
  "prose under a shader name": 'export const fragmentShader = "Explains the glow; and the radius.";',
  "prose in a shader field": 'export const help = { fragmentShader: "Explains the glow.", vertexShader: `Moves ${1} point.` as string };',
  "prose passed on by name": 'const fragmentShader = "Explains the glow."; export const help = { fragmentShader }; show(fragmentShader);',
  "prose assigned to a shader field": 'help.fragmentShader = "Explains the glow.";',
  "unused import": 'import { ShaderMaterial } from "three"; export const a = 1;',
  "interface": "export interface Uniforms { fragmentShader: string; material: ShaderMaterial }",
  "declared class": "export declare class Art extends ShaderMaterial { fragmentShader: string }",
  "type argument and cast": "export const a = load<ShaderMaterial>(b as ShaderMaterial);",
  "function overload": "export function f(fragmentShader: ShaderMaterial): void; export function f() {}",
})) for (const file of ["src/art.ts", "src/art.tsx"]) assert.equal(draws(source, file), false, why);

for (const [why, source] of Object.entries({
  "canvas call": drawing,
  "optional and asserted canvas calls": "(canvas.getContext('2d') as Context)?.fillRect(0, 0, 9, 9);",
  "WebGL draw": "gl!.drawArrays(gl!.TRIANGLES, 0, 3);",
  "material": "new THREE.ShaderMaterial({ fragmentShader: source });",
  "raw material": "new RawShaderMaterial(options);",
  "material subclass": "export class Glow extends ShaderMaterial {}",
  "JSX material": "export const Glow = () => <shaderMaterial args={[options]} />;",
  "JSX shader": "export const Glow = () => <Material fragmentShader={source} />;",
  "shaders from another module": 'import { vertexShader, fragmentShader } from "./source"; program(gl, vertexShader, fragmentShader);',
  "shader built up by name": 'let fragmentShader = ""; fragmentShader += chunk; compile(gl, fragmentShader);',
  "patched material": 'material.onBeforeCompile = s => { s.vertexShader = s.vertexShader.replace("#include <begin_vertex>", chunk); };',
  "shader with commented prose": 'export default `// Don\'t raise the glow: it burns.\nvoid main() { gl_FragColor = vec4(1.0); /* it\'s "hot" */ }`;',
  "GLSL 3 shader": "export const paint = `#version 300 es\nprecision highp float;\nin vec2 at;\nout vec4 color;\nvoid main() { color = vec4(at, 0.0, 1.0); }`;",
  "GLSL 3 chunk": 'export const io = "in vec2 at;\\nout vec4 color;";',
  "function chunk": "export const noise = `float noise(vec2 p) { return fract(sin(dot(p, vec2(12.9, 78.2))) * 43758.5); }`;",
  "statement chunk": "export const tint = `vec3 tone = mix(low, high, at.y);`;",
  "output chunk": 'export const out = "gl_FragColor.rgb *= tone;";',
  "struct chunk": "export const ray = `struct Ray { vec3 from; vec3 to; };\nRay cast(vec2 at) { Ray ray; ray.to = vec3(at, 1.0); return ray; }\nfloat hit(Ray ray, float far) { return ray.to.z > far ? far : ray.to.z; }`;",
  "composed shader": "export const paint = `${noise}\nvoid main() { ${body} }`;",
  "joined shader": 'export const paint = ["void main() {", "  tone *= 2.0;", "  gl_FragColor = tone;", "}"].join("\\n");',
  "added shader": 'export const paint = "void main() {" + body + "gl_FragColor = tone;" + "}";',
})) assert.equal(draws(source, "src/art.tsx"), true, why);

const pair = (first: string, second: string, main = 'import "./a"; import "./b";') =>
  suggest({ "src/main.ts": main, "src/a.ts": first, "src/b.ts": second });
assert.equal(pair(drawing, drawing), undefined, "A tie suggests nothing");
for (const extra of ["// glow, density", "/* gl_FragColor */", 'const tip = "More glow; more density";', "type Look = { glow: number };", "// glsl"])
  assert.equal(pair(drawing, drawing + "\n" + extra), undefined, "Only code can break a tie: " + extra);
const paint = (body: string) => `export default \`void main() { ${body} gl_FragColor = vec4(1.0); }\`;`;
assert.equal(pair(paint("float glow = 1.0;"), paint("float glow = 1.0; // radius\n /* hue */")), undefined, "Nor can a comment inside a shader");
assert.equal(pair(paint("float glow = 1.0;"), paint("float glow = 1.0; float radius = 2.0;")), "src/b.ts", "Shader names still count");
assert.equal(pair(drawing, drawing + " const glow = 2;"), "src/b.ts", "Script names still count");
const patch = (chunk: string) => `s.vertexShader = s.vertexShader.replace("// here", "${chunk}");`;
assert.equal(pair(patch("p.z += sin(p.x);"), patch("p.z += sin(p.x * density) * amplitude;")), "src/b.ts", "So do names in a patched chunk");
assert.equal(pair("context.arc(0, 0, 9);", paint("")), "src/b.ts", "A shader weighs more than a canvas call");
assert.equal(pair("const radius = 1, glow = 2, hue = 3; context.arc(radius, glow, hue);", paint("")), "src/a.ts", "Names keep their weight");

const typed = 'const glow = 1, radius = 2; new ShaderMaterial({ glow, radius });';
for (const only of [
  'import type { Look } from "./a";', 'import { type Look, type Tone } from "./a";', 'import type Look from "./a";',
  'export type { Look } from "./a";', 'export { type Look } from "./a";', 'export type * from "./a";',
]) assert.equal(pair(typed, drawing, only + ' import "./b";'), "src/b.ts", "Follows no types: " + only);
for (const real of ['import { type Look, look } from "./a";', 'import {} from "./a";', 'import look from "./a";', 'export { look } from "./a";', 'export * from "./a";'])
  assert.equal(pair(typed, drawing, real + ' import "./b";'), "src/a.ts", "Still follows code: " + real);

const heavy = "/*".repeat(180_000), started = Date.now();
draws(`export const a = ${JSON.stringify(heavy)};`);
draws(`export const a = ${JSON.stringify("= gl_a ".repeat(50_000))};`);
for (const part of ['"glow = 1;"', "glow"]) draws("export const a = " + Array(2_000).fill(part).join(" + ") + ";");
assert(Date.now() - started < 5000, "Reading stays linear in the size of a string");
console.log("PASS the suggested drawing counts only code that runs, and follows no types");
