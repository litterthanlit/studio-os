import { RAMP, yearsAt, YEARS, type Weather } from "./weather";

/** Four ways to lay out the same hours: a chart, a spiral, a tower and a calendar. */
export const SHAPES = { now: 0, a: 1, b: 2, c: 3 } as const;
export type ShapeName = keyof typeof SHAPES;
export type FieldState = { shape: ShapeName; coil: number; grain: number; /** 0 lights every year, 1 to 11 lights one. */ year: number };

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec4 aTime;    // years since 2015, share of the day, temperature, the day's average
layout(location=1) in vec3 aAir;     // lift of the coil, pressure, rain
uniform mat4 uView;
uniform vec2 uScale;
uniform float uShift, uFrom, uTo, uMix, uCoil, uSize, uYear, uGlow, uFar;
uniform vec3 uRamp[5];
out vec4 vColor;
const float TAU = 6.2831853;
float chance(float salt) { return fract(sin(float(gl_VertexID) * 12.9898 + salt) * 43758.5453); }
vec3 place(float shape) {
  float years = aTime.x;
  float angle = 3.14159265 + TAU * (years - 0.04);
  float swing = (aTime.z - aTime.w) * uCoil;
  if (shape < 0.5) return vec3((years / ${YEARS}.0 - 0.5) * 72.0, (aTime.z - 12.0) * 0.62, 0.0);
  if (shape < 1.5) {
    float wide = 9.0 + 26.0 * years / ${YEARS}.0 + swing;
    return vec3(cos(angle) * wide, (aAir.y - 1010.0) * 0.15 + aAir.x * uCoil, sin(angle) * wide);
  }
  if (shape < 2.5) {
    float warm = 6.0 + (aTime.w + 14.0) * 0.52 + swing;
    return vec3(cos(angle) * warm, (years / ${YEARS}.0 - 0.5) * 42.0 + aAir.x * uCoil, sin(angle) * warm);
  }
  return vec3((fract(years) - 0.5) * 72.0, (5.0 - floor(years) + (aTime.y - 0.5) * 0.84) * 3.3, 0.0);
}
void main() {
  float late = clamp(uMix * 1.6 - 0.6 * aTime.x / ${YEARS}.0, 0.0, 1.0);
  vec3 p = mix(place(uFrom), place(uTo), late * late * (3.0 - 2.0 * late));
  p += (vec3(chance(1.0), chance(2.0), chance(3.0)) - 0.5) * (uGlow > 0.5 ? 0.5 : 0.12);
  vec4 seen = uView * vec4(p, 1.0);
  gl_Position = vec4(seen.xy * uScale + vec2(0.0, uShift * -seen.z), -seen.z - 0.2, -seen.z);
  float heat = clamp((aTime.z + 14.0) / 50.0, 0.0, 0.9999) * 4.0;
  int at = int(heat);
  vec3 color = mix(uRamp[at], uRamp[at + 1], fract(heat)) + vec3(0.4, 0.62, 1.0) * min(aAir.z, 5.0) * 0.1;
  float lit = uYear < 0.5 || floor(aTime.x) == uYear - 1.0 ? 1.0 : 0.1;
  float depth = mix(1.0, 0.4, smoothstep(uFar - 30.0, uFar + 38.0, -seen.z));
  gl_PointSize = uSize * uFar / -seen.z * (1.0 + min(aAir.z, 4.0) * 0.25);
  if (uGlow > 0.5) gl_PointSize = gl_VertexID % 11 == 0 ? gl_PointSize * 9.0 : 0.0;
  vColor = vec4(color, (uGlow > 0.5 ? 0.03 : 0.4) * lit * depth);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec4 vColor;
uniform float uGlow;
out vec4 color;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = vColor.a * (uGlow > 0.5 ? pow(max(0.0, 1.0 - d), 2.0) : 1.0 - smoothstep(0.4, 1.0, d));
  color = vec4(vColor.rgb * a, a);
}`;

/** How each shape is seen: the tilt, and half the width and height it needs. */
const SEEN = [
  { tilt: 0, wide: 38, tall: 19, turns: 0 },
  { tilt: 0.66, wide: 38, tall: 27, turns: 1 },
  { tilt: 0.2, wide: 27, tall: 27, turns: 1 },
  { tilt: 0, wide: 38, tall: 19.5, turns: 0 },
] as const;
const TAN = Math.tan(Math.PI / 8);
const MORPH = 1100;

/** Draws the weather on a canvas. Null when the browser has no WebGL 2, and the still picture stays. */
export function weatherField(canvas: HTMLCanvasElement, weather: Weather, first: FieldState, onSlow: () => void) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, powerPreference: "low-power" });
  if (!gl) return null;

  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const at = (name: string) => gl.getUniformLocation(program, name);
  const uniforms = Object.fromEntries(["uView", "uScale", "uShift", "uFrom", "uTo", "uMix", "uCoil", "uSize", "uYear", "uGlow", "uFar"].map((name) => [name, at(name)]));
  gl.uniform3fv(at("uRamp"), RAMP.flatMap((hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)));

  // A few grains between each sample and the next make it one thread.
  const grains = canvas.clientWidth < 500 ? 3 : 5;
  const { count, temperature, average, pressure, rain } = weather;
  const total = (count - 1) * grains;
  const points = new Float32Array(total * 7);
  const lift = Array.from({ length: 12 }, (_, i) => Math.sin(((i * 2 - 14) / 24) * Math.PI * 2));
  const swing = (i: number) => {
    let sum = 0;
    const from = Math.max(0, i - 6);
    const to = Math.min(count, i + 6);
    for (let j = from; j < to; j++) sum += Math.abs(temperature[j]! - average[j]!);
    return (sum / (to - from)) * 1.57;
  };
  let here = [yearsAt(0), 0, temperature[0]!, average[0]!, lift[0]! * swing(0), pressure[0]!, rain[0]!];
  for (let i = 0; i < count - 1; i++) {
    const j = i + 1;
    const next = [yearsAt(j), (j % 12) / 12, temperature[j]!, average[j]!, lift[j % 12]! * swing(j), pressure[j]!, rain[j]!];
    for (let g = 0; g < grains; g++) {
      const share = g / grains;
      for (let k = 0; k < 7; k++) points[(i * grains + g) * 7 + k] = here[k]! + ((k === 1 && next[1] === 0 ? 1 : next[k]!) - here[k]!) * share;
    }
    here = next;
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);

  let state = first;
  let from: number = SHAPES[first.shape];
  let mix = 1;
  let turning = false;
  let visible = true;
  let yaw = 0;
  let nudge = 0;
  let last = 0;
  let frame = 0;
  let slow = 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  const draw = (now: number) => {
    frame = 0;
    // Without a graphics card, turning would keep the processor busy for a jerky picture.
    slow = turning && last && now - last > 120 ? slow + 1 : 0;
    if (slow === 6) onSlow();
    const passed = last ? Math.min(50, now - last) : 16;
    last = now;
    mix = still.matches ? 1 : Math.min(1, mix + passed / MORPH);
    if (turning) yaw += passed * 0.00009;
    const box = canvas.getBoundingClientRect();
    const sharp = Math.min(devicePixelRatio, 2);
    const [width, height] = [Math.round(box.width * sharp), Math.round(box.height * sharp)];
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    gl.viewport(0, 0, width, height);

    const ease = mix * mix * (3 - 2 * mix);
    const [a, b] = [SEEN[from]!, SEEN[SHAPES[state.shape]]!];
    const blend = (key: "tilt" | "wide" | "tall" | "turns") => a[key] + (b[key] - a[key]) * ease;
    // The title covers the top of the canvas and the panel the bottom, so the drawing keeps to the part between.
    const style = getComputedStyle(canvas);
    const [covered, header] = ["--covered", "--header"].map((name) => parseFloat(style.getPropertyValue(name)) || 0) as [number, number];
    const open = 1 - (covered + header) / box.height;
    const aspect = width / height;
    const far = Math.max(blend("wide") / aspect, blend("tall") / open) / TAN * 1.04 + 12 * blend("turns");
    const turn = (yaw + nudge) * blend("turns");
    const tilt = blend("tilt");
    const [cy, sy, cx, sx] = [Math.cos(turn), Math.sin(turn), Math.cos(tilt), Math.sin(tilt)];
    gl.uniformMatrix4fv(uniforms.uView!, false, [cy, sx * sy, -cx * sy, 0, 0, cx, sx, 0, sy, -sx * cy, cx * cy, 0, 0, 0, -far, 1]);
    gl.uniform2f(uniforms.uScale!, 1 / (TAN * aspect), 1 / TAN);
    gl.uniform1f(uniforms.uShift!, (covered - header) / box.height);
    gl.uniform1f(uniforms.uFrom!, from);
    gl.uniform1f(uniforms.uTo!, SHAPES[state.shape]);
    gl.uniform1f(uniforms.uMix!, mix);
    gl.uniform1f(uniforms.uCoil!, state.coil / 100);
    gl.uniform1f(uniforms.uSize!, (state.grain * sharp * Math.max(0.62, Math.min(1, box.width / 760))) / 1.25);
    gl.uniform1f(uniforms.uYear!, state.year);
    gl.uniform1f(uniforms.uFar!, far);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const glow of [1, 0]) {
      gl.uniform1f(uniforms.uGlow!, glow);
      gl.drawArrays(gl.POINTS, 0, total);
    }
    canvas.dataset.drawn = String(Number(canvas.dataset.drawn ?? 0) + 1);
    if (visible && ((turning && blend("turns") > 0) || mix < 1)) ask();
    else last = 0;
  };
  const ask = () => { frame ||= requestAnimationFrame(draw); };

  const sizes = new ResizeObserver(ask);
  sizes.observe(canvas);
  const seen = new IntersectionObserver(([entry]) => { visible = entry!.isIntersecting; if (visible) ask(); });
  seen.observe(canvas);

  return {
    set(next: FieldState) {
      if (next.shape !== state.shape) {
        from = SHAPES[state.shape];
        mix = 0;
      }
      state = next;
      ask();
    },
    turn(on: boolean) { turning = on; ask(); },
    drag(by: number) { nudge += by; ask(); },
    stop() {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      seen.disconnect();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
