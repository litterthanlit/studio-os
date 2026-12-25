export const instrument = {
  version: 1,
  route: "/",
  canvas: "#field",
  width: 1280,
  height: 800,
  seekable: true,
  controls: { turbulence: 0.62, gravity: 0.47, spread: 0.32, seed: 17 },
  ranges: { turbulence: [0, 1, 0.01], gravity: [0, 1, 0.01], spread: [0.02, 1, 0.01], seed: [0, 1000, 1] }
};

export function mountStudio(canvas, values) {
  const gl = canvas.getContext("webgl2", { antialias: false, preserveDrawingBuffer: true });
  if (!gl) throw Error("WebGL2 required");
  const program = gl.createProgram();

  function compile(kind, source) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error("Invalid shader");
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }

  compile(gl.VERTEX_SHADER, `#version 300 es
    precision highp float;
    uniform vec4 controls;
    uniform float t;
    out vec2 local;
    out vec3 ink;
    float hash(float n) {
      vec3 p = fract(vec3(n) * vec3(0.1031, 0.1030, 0.0973));
      p += dot(p, p.yzx + 33.33);
      return fract((p.x+p.y)*p.z);
    }
    const vec2 quad[6] = vec2[6](vec2(-1,-1),vec2(1,-1),vec2(-1,1),vec2(-1,1),vec2(1,-1),vec2(1,1));
    void main() {
      float id = float(gl_InstanceID);
      float a = hash(id + controls.w);
      float b = hash(0.31*id + 725.);
      float c = hash(2.1*id + 11.);
      float angle = a * 6.283185 + t * (0.13 + 0.08 * b);
      float arc = sin(3.0*angle + t*0.6 + 2.0*b);
      float band = floor(b*13.)/12.;
      float phase = angle + 0.85*band + controls.x * cos(4.*angle - t*0.23 + b);
      float radius = 0.57 + 0.2 * (b-0.5) + 0.08 * arc + controls.z * (c-0.5) * (c-0.5);
      vec3 p = vec3(cos(phase)*radius, sin(phase)*radius, controls.x*arc*0.31 + 0.28*(band-0.5));
      float incline = 1.1 + 1.1 * (controls.y-0.5) + 0.08*sin(t*0.53);
      vec2 turn = mat2(cos(incline),sin(incline),-sin(incline),cos(incline)) * p.yz;
      vec2 point = mat2(.92,.39,-.39,.92) * vec2(p.x, turn.x);
      float size = (0.9 + c*c*1.35) * (1.0 + turn.y*0.51);
      local = quad[gl_VertexID];
      vec2 position = point * (1.13 + 0.08*turn.y) * vec2(0.78,1.24);
      gl_Position = vec4(position + local*size/vec2(640,400),0.0,1.0);
      vec3 sea = mix(vec3(0.08,0.18,0.72),vec3(0.20,0.94,1.0),smoothstep(-0.45,0.35,turn.y));
      ink = mix(sea, vec3(1.,.53,.22), smoothstep(.83,.97,b)) * (.18 + .78*c*c);
    }`);
  compile(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    in vec2 local;
    in vec3 ink;
    out vec4 paint;
    void main() {
      float radius = dot(local,local);
      float alpha = 1.0-smoothstep(0.01,1.0,radius);
      paint = vec4(ink*alpha,1.0);
    }`);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error("Could not link");
  gl.useProgram(program);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.clearColor(0.017, 0.024, 0.043, 1);
  const knobs = gl.getUniformLocation(program, "controls");
  const elapsed = gl.getUniformLocation(program, "t");
  return timeMs => {
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(knobs, values.turbulence, values.gravity, values.spread, values.seed);
    gl.uniform1f(elapsed, timeMs / 1000);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, 18_000);
    return gl.getError() === gl.NO_ERROR;
  };
}
