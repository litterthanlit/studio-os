import { Lens } from "little-lens";
import { HALF, PAINT, SPREAD, sway } from "./look.js";
import { rowsOf } from "./rows.js";
import { fragment, vertex } from "./shaders.js";

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
let events = 0;

class Art {
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = canvas.getContext("webgl2", { antialias: false });
    this.zoom = 0.9;
    this.lens = new Lens(1.05);
    this.spring = { soft: 0.12 };
    this.lift = 0;
    this.time = 0;
    this.last = performance.now();
    const { gl } = this;
    this.program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(kind);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(this.program, shader);
    }
    gl.linkProgram(this.program);
    gl.useProgram(this.program);
    this.at = Object.fromEntries(["uTime", "uSpread", "uLift", "uInk", "uScale"].map((name) => [name, gl.getUniformLocation(this.program, name)]));
    const corners = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(this.program, "corner");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    this.dots = gl.createBuffer();
    this.show(60);
    this.frame = this.frame.bind(this);
    requestAnimationFrame(this.frame);
  }

  show(count) {
    const { gl } = this;
    this.rows = rowsOf(count);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dots);
    gl.bufferData(gl.ARRAY_BUFFER, this.rows, gl.STATIC_DRAW);
    const dot = gl.getAttribLocation(this.program, "dot");
    gl.enableVertexAttribArray(dot);
    gl.vertexAttribPointer(dot, 3, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(dot, 1);
  }

  frame(now) {
    const { gl, canvas, at } = this;
    const delta = Math.min(0.1, (performance.now() - this.last) / 1000);
    this.last = performance.now();
    this.time += delta;
    this.lift += (sway.reach * Math.sin(this.time * sway.rate) - this.lift) * this.spring.soft;
    if (canvas.width !== canvas.clientWidth) {
      [canvas.width, canvas.height] = [canvas.clientWidth, canvas.clientHeight];
      this.lens.aspect = canvas.width / canvas.height;
      this.lens.updateScale();
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    const [paint] = PAINT;
    gl.clearColor(...rgb(paint.ground), 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(at.uTime, this.time);
    gl.uniform1f(at.uSpread, (SPREAD + HALF) * this.zoom);
    gl.uniform1f(at.uLift, this.lift);
    gl.uniform2fv(at.uScale, this.lens.scale);
    gl.uniform3fv(at.uInk, rgb(paint.ink));
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.rows.length / 3);
    requestAnimationFrame(this.frame);
  }
}

globalThis.art = new Art(document.getElementById("art"));
addEventListener("pointermove", () => {
  events += 1;
  document.getElementById("count").textContent = `${events} moves`;
});
