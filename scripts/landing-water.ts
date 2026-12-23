/**
 * Draws the sea in the landing page's sample app, so no stock photo is needed.
 * Run `npx tsx scripts/landing-water.ts` after changing it, then `npm run landing:pictures`.
 */
import path from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";

const common = `#version 300 es
precision highp float;
uniform vec2 size; out vec4 color;
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }
float fbm(vec2 p){ float s = 0., a = .5; for (int i = 0; i < 6; i++) { s += a*noise(p); p = mat2(1.6,1.2,-1.2,1.6)*p + 7.3; a *= .5; } return s; }
vec2 cell(vec2 p){ vec2 i = floor(p), f = fract(p); float a = 9., b = 9.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 g = vec2(x,y); vec2 o = vec2(hash(i+g), hash(i+g+19.7));
    float d = length(g + o - f); if (d < a) { b = a; a = d; } else if (d < b) b = d; } return vec2(a, b); }
float web(vec2 p){ p += 0.55*vec2(fbm(p*.9), fbm(p*.9+31.)); vec2 c = cell(p); return 1. - smoothstep(0., .32, c.y - c.x); }
vec3 finish(vec3 c, vec2 px){ return pow(clamp(c + (hash(px) - .5)*.012, 0., 1.), vec3(1./2.2)); }
vec3 rgb(float r, float g, float b){ return pow(vec3(r,g,b)/255., vec3(2.2)); }
`;

const pictures = {
  /** Morning haze over open water. The bottom edge meets the water line. */
  above: { width: 1400, height: 820, code: `
float swell(vec2 p){ float h = 0., a = .5, f = .35; vec2 q = p;
  for (int i = 0; i < 7; i++) { float t = 1.25 + float(i)*1.9; vec2 d = vec2(cos(t*.55+1.1), sin(t*.55+1.1));
    q += .22*vec2(noise(q*f+3.), noise(q*f+9.)); h += a*(1. - abs(sin(dot(q,d)*f + 3.*noise(q*f*.5 + t)))); a *= .47; f *= 1.95; } return h; }
vec3 sky(vec2 u){ float y = clamp(u.y, 0., 1.); vec3 c = mix(rgb(246.,226.,204.), rgb(196.,216.,220.), smoothstep(0., .5, y)); c = mix(c, rgb(138.,176.,190.), smoothstep(.35, 1.1, y));
  float clouds = smoothstep(.46, .78, fbm(vec2(u.x*1.7 + 2., y*6.5))); c = mix(c, rgb(255.,240.,224.), clouds*.5*smoothstep(.04,.3,y));
  float sun = length((u - vec2(-.42,.13))*vec2(1.,1.25)); c += rgb(255.,206.,150.)*(.55*exp(-sun*5.) + 1.3*smoothstep(.047,.036,sun)); return c; }
void main(){ vec2 px = gl_FragCoord.xy; vec2 u = (px - vec2(size.x*.5, 0.))/size.y; float horizon = .2; vec3 c;
  if (u.y > horizon) { vec2 s = vec2(u.x, u.y - horizon); c = sky(s);
    for (int i = 0; i < 3; i++) { float k = float(i); float rise = smoothstep(.02 + k*.17, .95, u.x)*(.17 - k*.03); float ridge = rise*(.72 + .56*fbm(vec2(u.x*(3.+k*2.) + k*11., k))) - .004;
      vec3 land = mix(rgb(178.,196.,196.), rgb(62.,92.,94.), k/2.4); land = mix(land, c, .32*exp(-s.y*22.)); land *= .93 + .14*fbm(s*vec2(38.,70.) + k*5.); c = mix(c, land, smoothstep(-.0015, .0015, ridge - s.y)); } }
  else { float z = .34/(horizon - u.y + .0035); vec2 p = vec2(u.x*z, z); float e = .012 + z*.0035; float h = swell(p*2.1);
    float amp = .55/(1. + z*.10); vec3 n = normalize(vec3(-(swell((p+vec2(e,0))*2.1)-h)/e*amp*.26, 1., -(swell((p+vec2(0,e))*2.1)-h)/e*amp*.26));
    vec3 ray = normalize(vec3(u.x, (u.y - horizon), 1.)); float f = .03 + .97*pow(1. - max(dot(-ray, n), 0.), 5.); vec3 r = reflect(ray, n);
    vec3 mirror = sky(vec2(r.x/max(r.z,.2), abs(r.y)*1.1 + .01)); vec3 deep = mix(rgb(18.,78.,82.), rgb(62.,138.,134.), clamp(h*.95 - .25, 0., 1.)); c = mix(deep, mirror, clamp(f, 0., .94));
    float path = exp(-pow((u.x + .42)*(2.6 + (horizon - u.y)*3.), 2.)); c += rgb(255.,214.,164.)*path*pow(max(1. - abs(r.x + .3*r.z)*1.2, 0.), 6.)*smoothstep(.62,.98,h)*1.5;
    c = mix(c, sky(vec2(u.x, .015)), exp(-(horizon - u.y)*30.)*.78); }
  color = vec4(finish(c, px), 1.); }` },
  /** Under the surface, looking out over the sea bed. The top edge meets the water line. */
  under: { width: 1400, height: 1000, code: `
void main(){ vec2 px = gl_FragCoord.xy; vec2 u = vec2((px.x - size.x*.5)/size.x*1.7, 1. - px.y/size.y); float d = u.y;
  vec3 c = mix(rgb(104.,186.,178.), rgb(28.,116.,120.), smoothstep(0., .3, d)); c = mix(c, rgb(9.,66.,76.), smoothstep(.2, .62, d)); c = mix(c, rgb(4.,38.,48.), smoothstep(.5, 1., d));
  vec2 sun = vec2(-.42, -.55); vec2 v = u - sun; float a = atan(v.x, v.y);
  float rays = pow(fbm(vec2(a*9., 2.)), 2.)*1.4 + pow(noise(vec2(a*42., length(v)*.6)), 3.)*.55; rays *= exp(-d*2.5)*exp(-abs(a - .12)*1.15); c += rgb(178.,236.,214.)*rays*.95;
  float z = .15/(d + .055); vec2 roof = vec2(u.x*z*9., z*13.); c += rgb(226.,255.,240.)*pow(web(roof), 2.)*exp(-d*17.)*.42;
  float bed = .60 + .05*(fbm(vec2(u.x*1.6 + 4., 1.)) - .5) - .05*smoothstep(.1, .85, u.x);
  if (d > bed) { float q = .25/(d - bed + .05); vec2 p = vec2(u.x*q*4., q*4.); float sand = fbm(p*2.2); float ripple = .5 + .5*sin(p.y*7. + 5.*fbm(p*.8)); vec3 g = rgb(52.,116.,110.)*(.45 + .5*sand + .14*ripple);
    g += rgb(150.,224.,200.)*pow(web(p*1.7), 2.)*.26*exp(-abs(u.x + .2)*.8); c = mix(c, g, smoothstep(0., .22, d - bed)*.62); }
  for (int i = 0; i < 3; i++) { float k = float(i); vec2 g = u*vec2(34. + k*26.) + k*17.; vec2 id = floor(g); vec2 o = vec2(hash(id), hash(id+5.)); float m = hash(id + 9.); if (m > .82) c += rgb(200.,240.,226.)*smoothstep(.07*m, 0., length(fract(g) - .2 - .6*o))*.16*exp(-d*1.2); }
  c *= 1. - .3*smoothstep(.35, 1., abs(u.x)); color = vec4(finish(c, px), 1.); }` },
  /** Straight down on a beach, with open water on the left for the words. */
  shore: { width: 1400, height: 820, code: `
void main(){ vec2 px = gl_FragCoord.xy; vec2 u = px/size.y; float edge = 1.45 + .16*(u.y - .5) + .11*(fbm(vec2(u.y*1.5, 3.)) - .5)*2. + .035*(fbm(u*7.) - .5); float s = edge - u.x;
  vec3 dry = rgb(222.,203.,174.)*(.93 + .10*fbm(u*24.) + .05*hash(px)); vec3 wet = rgb(158.,138.,112.)*(.95 + .10*fbm(u*18.)); vec3 c = mix(wet, dry, smoothstep(.03, .15, -s + .05*(fbm(u*5.)-.5)));
  float w = smoothstep(-.002, .004, s); vec3 sea = mix(rgb(150.,196.,180.), rgb(52.,146.,146.), smoothstep(0., .22, s)); sea = mix(sea, rgb(16.,90.,102.), smoothstep(.12, .52, s)); sea = mix(sea, rgb(7.,50.,64.), smoothstep(.40, 1.1, s));
  sea *= .80 + .42*fbm(u*vec2(4.,2.6) + 2.); vec2 q = u*vec2(13.,6.) + 1.6*vec2(fbm(u*3.), fbm(u*3.+8.)); float chop = fbm(q*1.6) - fbm(q*1.6 + vec2(.22,.10)); sea *= 1. + chop*1.55;
  sea += rgb(170.,232.,214.)*pow(web(u*26.), 2.)*.13*smoothstep(.5, .06, s); c = mix(c, sea, w*smoothstep(-.02, .10, s) + w*.35*(1. - smoothstep(-.02,.10,s)));
  float foam = 0.; for (int i = 0; i < 3; i++) { float k = float(i); float at = .006 + k*.075 + .012*k*k + .045*(fbm(vec2(u.y*(3.4 - k*.4) + k*7., k*3.)) - .5)*(1. + k*.4); float trail = s - at; float lace = web(u*(24. - k*3.) + k*5.); float fine = web(u*62. + k);
    float crest = smoothstep(-.003, .003, trail)*(1. - smoothstep(.006, .022, trail)); float tail = smoothstep(0., .008, trail)*(1. - smoothstep(.01, .085 - k*.008, trail))*(.62*lace + .38*lace*fine);
    float broken = smoothstep(.30 + k*.045, .56 + k*.03, fbm(vec2(u.y*4.2 + k*13., k*2. + s*2.))); foam = max(foam, (crest*(.72 + .28*fine) + tail)*(k < .5 ? 1. : broken)*(1. - k*.10)); }
  c = mix(c, vec3(.93,.96,.94), clamp(foam, 0., 1.)*.94); color = vec4(finish(c, px), 1.); }` },
  /** One day of sky from midnight to midnight, over that day's tide. 720 units wide, with the zero line 38 above the bottom. */
  day: { width: 1440, height: 1240, code: `
float tide(float t){ float a = 1.8, b = 8.1, l = 4.6, h = .9; if (t > 8.1) { a = 8.1; b = 14.33; l = .9; h = 4.8; } if (t > 14.33) { a = 14.33; b = 20.52; l = 4.8; h = 1.1; } if (t > 20.52) { a = 20.52; b = 26.8; l = 1.1; h = 4.7; } return l + (h - l)*(1. - cos(3.14159265*(t - a)/(b - a)))*.5; }
vec3 stop5(float t, vec3 night, vec3 dawn, vec3 noon, vec3 dusk){ vec3 c = mix(night, dawn, smoothstep(1.5, 7.4, t)); c = mix(c, noon, smoothstep(6., 12., t)); c = mix(c, dusk, smoothstep(13.5, 19.6, t)); return mix(c, night, smoothstep(17.6, 24.6, t)); }
vec3 heaven(float t, float y){ vec3 low = stop5(t, rgb(52.,78.,104.), rgb(248.,208.,172.), rgb(222.,234.,230.), rgb(240.,178.,150.)); vec3 high = stop5(t, rgb(15.,30.,52.), rgb(122.,146.,172.), rgb(136.,184.,200.), rgb(122.,134.,166.)); return mix(low, high, smoothstep(80., 430., y)); }
void main(){ vec2 px = gl_FragCoord.xy; float x = px.x/size.x*720., y = px.y/size.y*620. - 38., t = x/30.; float h = tide(t)*40.; vec3 c = heaven(t, y);
  float cloud = smoothstep(.50, .80, fbm(vec2(x*.007 + 3., y*.026 + 1.))); c = mix(c, stop5(t, rgb(40.,62.,88.), rgb(255.,222.,192.), rgb(255.,253.,248.), rgb(255.,206.,178.)), cloud*.5);
  float dark = 1. - smoothstep(2., 5.4, t)*(1. - smoothstep(20.4, 23.6, t)); vec2 g = vec2(x, y)/9.; float m = hash(floor(g)); if (m > .86) c += dark*vec3(.75,.85,1.)*smoothstep(.10, .0, length(fract(g) - .3 - .4*vec2(hash(floor(g)+3.), hash(floor(g)+8.))))*(m - .8)*4.*smoothstep(170., 260., y);
  float into = h - y; if (into > 0.) { vec3 top = mix(heaven(t, 90.), rgb(30.,128.,130.), .84); vec3 sea = mix(top, rgb(8.,62.,72.), smoothstep(0., 150., into)); float ray = pow(fbm(vec2((x + into*.35)*.055, 1.)), 2.); sea += rgb(170.,232.,214.)*ray*exp(-into/62.)*.62*(1. - dark*.75);
    sea *= .92 + .16*fbm(vec2(x*.02, y*.07)); c = mix(c, sea, smoothstep(0., .7, into)); }
  color = vec4(finish(c, px), 1.); }` },
};

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.PUPPETEER_EXECUTABLE_PATH, args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    await Promise.all(Object.entries(pictures).map(async ([name, { width, height, code }]) => {
      const page = await browser.newPage();
      const url = await page.evaluate(({ width, height, source }) => {
        const canvas = Object.assign(document.createElement("canvas"), { width, height });
        const gl = canvas.getContext("webgl2", { preserveDrawingBuffer: true })!;
        const program = gl.createProgram()!;
        for (const [type, text] of [[gl.VERTEX_SHADER, "#version 300 es\nvoid main(){ gl_Position = vec4(vec2[](vec2(-1,-1), vec2(3,-1), vec2(-1,3))[gl_VertexID], 0, 1); }"], [gl.FRAGMENT_SHADER, source]] as const) {
          const shader = gl.createShader(type)!;
          gl.shaderSource(shader, text); gl.compileShader(shader);
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
          gl.attachShader(program, shader);
        }
        gl.linkProgram(program); gl.useProgram(program);
        gl.uniform2f(gl.getUniformLocation(program, "size"), width, height);
        gl.viewport(0, 0, width, height); gl.drawArrays(gl.TRIANGLES, 0, 3);
        return canvas.toDataURL("image/png");
      }, { width, height, source: common + code });
      await sharp(Buffer.from(url.split(",")[1]!, "base64")).webp({ quality: 86 }).toFile(path.join(process.cwd(), `scripts/fixtures/landing-${name}.webp`));
    }));
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
