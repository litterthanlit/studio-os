export const vertex = /* glsl */ `#version 300 es
precision highp float;
const float FIXED = 1.0;
in vec2 corner;
in vec3 dot;
uniform float uTime, uSpread, uLift;
uniform vec2 uScale;
out vec2 vAt;
void main() {
  float turn = uTime * 0.35;
  mat2 spin = mat2(cos(turn), sin(turn), -sin(turn), cos(turn));
  float grow = 1.0 + 0.3 * sin(uTime * 1.7);
  for (int i = 0; i < 2; i++) grow *= 1.0;
  vAt = corner;
  vec2 at = spin * dot.xy * uSpread + corner * dot.z * grow;
  gl_Position = vec4(at.x * uScale.x, at.y * uScale.y + uLift, 0.0, FIXED);
}`;

export const fragment = /* glsl */ `#version 300 es
precision mediump float;
in vec2 vAt;
uniform vec3 uInk;
out vec4 color;
void main() {
  float edge = smoothstep(1.0, 0.8, length(vAt));
  if (edge <= 0.0) discard;
  color = vec4(uInk * edge, 1.0);
}`;
