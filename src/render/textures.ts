import { TEXTURES, type TextureName } from './build.ts';
import { COVER } from './trace.glsl.ts';

/**
 * Wood, plaster, cloth and stone, drawn by the graphics card when a scene opens. That way they are
 * sharp at any size, and the app carries no photos around.
 *
 * Each one yields a colour (as a square root, which spends the 8 bits where the eye needs them),
 * a roughness, and a height in mm from which the bumps are worked out afterwards.
 */
const PAINT = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
uniform int uKind;
uniform float uSize;
/** 0 for the colour and roughness, 1 for the height. */
uniform int uPart;
out vec4 result;

uint hash(uint x) { x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float chance(ivec2 p, ivec2 period, uint seed) {
  uvec2 q = uvec2(((p % period) + period) % period);
  return float(hash(q.x + hash(q.y + hash(seed)))) * 2.3283064e-10;
}
// All noise repeats at the edge of the tile, so copies of it join without a seam.
float noise(vec2 uv, ivec2 period, uint seed) {
  vec2 p = uv * vec2(period), f = fract(p);
  ivec2 i = ivec2(floor(p));
  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(chance(i, period, seed), chance(i + ivec2(1, 0), period, seed), f.x),
    mix(chance(i + ivec2(0, 1), period, seed), chance(i + ivec2(1, 1), period, seed), f.x), f.y);
}
float cloud(vec2 uv, ivec2 period, int octaves, uint seed) {
  float sum = 0.0, part = 0.5, total = 0.0;
  for (int i = 0; i < octaves; i++) {
    sum += part * noise(uv, period, seed + uint(i) * 17u);
    total += part;
    part *= 0.5;
    period *= 2;
  }
  return sum / total;
}
/** Distance to the nearest and second nearest of scattered points, and which one it was. */
vec3 cells(vec2 uv, ivec2 period, uint seed) {
  vec2 p = uv * vec2(period);
  ivec2 i = ivec2(floor(p));
  vec2 f = fract(p);
  vec3 best = vec3(9.0, 9.0, 0.0);
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 c = i + ivec2(x, y);
    vec2 q = vec2(x, y) + vec2(chance(c, period, seed), chance(c, period, seed + 5u)) - f;
    float d = dot(q, q);
    if (d < best.x) best = vec3(d, best.x, chance(c, period, seed + 9u));
    else if (d < best.y) best.y = d;
  }
  return vec3(sqrt(best.xy), best.z);
}

/** Board wood. The grain runs along x. */
void wood(vec2 uv, float boards, vec3 pale, vec3 deep, float age, out vec3 color, out float rough, out float height) {
  float board = floor(uv.y * boards), across = fract(uv.y * boards);
  uint own = uint(board) * 131u + uint(uKind) * 977u;
  float tone = chance(ivec2(int(board), 3), ivec2(64), own);
  vec2 q = vec2(uv.x + tone, uv.y);
  // Slow bends carry the year rings along; where a board was cut through the middle they close into arches.
  float bend = cloud(q, ivec2(2, int(boards) * 2), 3, own) * 2.0 + cloud(q, ivec2(6, int(boards) * 6), 2, own + 3u) * 0.35;
  float middle = abs(across - 0.3 - 0.4 * tone);
  float ring = (middle * 7.0 + bend * 2.6 + pow(middle, 2.0) * 10.0) * mix(0.8, 1.4, tone);
  float year = fract(ring);
  float late = smoothstep(0.35, 0.93, year) * (1.0 - smoothstep(0.93, 1.0, year));
  float fibre = cloud(q, ivec2(10, 520), 3, own + 11u), fine = noise(q, ivec2(40, 1400), own + 23u);
  float pore = smoothstep(0.70, 0.92, noise(q, ivec2(64, 1100), own + 31u)) * (0.25 + 0.75 * (1.0 - late)) * smoothstep(0.3, 0.6, noise(q, ivec2(11, 60), own + 33u));
  float ray = smoothstep(0.80, 0.9, noise(q, ivec2(46, 260), own + 37u)) * smoothstep(0.55, 0.7, noise(q, ivec2(9, 24), own + 41u));
  float shade = late * 0.5 + (fibre - 0.5) * 0.75 + (cloud(q, ivec2(3, 14), 3, own + 51u) - 0.5) * 0.9 + (tone - 0.5) * 0.5;
  color = mix(pale, deep, clamp(shade + 0.3, 0.0, 1.0));
  color *= 1.0 - 0.3 * pore + 0.1 * ray;
  color *= 0.94 + 0.12 * fine;
  rough = 0.52 + 0.14 * (fibre - 0.5) + 0.2 * pore - 0.08 * ray;
  height = -0.05 * pore + 0.018 * (fibre - 0.5) - 0.012 * late;
  if (age > 0.0) {
    // Rain and sun wash the soft wood out and leave the rings standing, silver grey on top.
    float crack = smoothstep(0.62, 0.70, noise(q, ivec2(5, 150), own + 61u)) * smoothstep(0.5, 0.75, cloud(q, ivec2(7, 30), 3, own + 67u));
    float silver = clamp(0.62 + (cloud(q, ivec2(5, 18), 4, own + 71u) - 0.5) * 1.5, 0.0, 1.0);
    vec3 grey = mix(vec3(0.30, 0.275, 0.245), vec3(0.17, 0.15, 0.13), clamp(shade + 0.35, 0.0, 1.0));
    color = mix(color, grey, silver * age) * (1.0 - 0.75 * crack) * (0.86 + 0.28 * fine);
    rough = 0.8 + 0.1 * (fibre - 0.5);
    height = 0.16 * late + 0.14 * (fibre - 0.5) + 0.05 * (fine - 0.5) - 0.7 * crack - 0.08 * pore;
  }
}

void main() {
  vec2 uv = gl_FragCoord.xy / uSize;
  vec3 color = vec3(0.5);
  float rough = 0.6, height = 0.0;
  if (uKind == 0) wood(uv, 5.0, vec3(0.50, 0.325, 0.185), vec3(0.275, 0.15, 0.072), 0.0, color, rough, height);
  else if (uKind == 1) wood(uv, 3.0, vec3(0.40, 0.27, 0.165), vec3(0.20, 0.12, 0.065), 0.92, color, rough, height);
  else if (uKind == 2) {
    // Plaster: rolled paint on a trowelled wall.
    float roll = cloud(uv, ivec2(150), 3, 1u), trowel = cloud(uv + (cloud(uv, ivec2(4), 2, 7u) - 0.5) * 0.1, ivec2(5, 9), 4, 3u);
    color = vec3(0.97 + 0.03 * trowel);
    rough = 0.85;
    height = 0.10 * roll + 0.9 * trowel;
  } else if (uKind == 3) {
    // Cloth: threads that pass over and under each other.
    const float threads = 72.0;
    vec2 wave = vec2(cloud(uv, ivec2(6, 40), 2, 5u), cloud(uv, ivec2(40, 6), 2, 6u)) * 0.6;
    vec2 p = uv * threads + wave;
    vec2 f = abs(fract(p) - 0.5) * 2.0;
    bool over = mod(floor(p.x) + floor(p.y), 2.0) < 0.5;
    float along = over ? f.x : f.y, side = over ? f.y : f.x;
    ivec2 thread = over ? ivec2(int(floor(p.y)), 0) : ivec2(int(floor(p.x)), 1);
    float top = sqrt(max(0.0, 1.0 - side * side)) * (1.0 - 0.35 * along * along);
    float own = chance(thread, ivec2(72, 4), 3u), hair = noise(uv, over ? ivec2(90, 700) : ivec2(700, 90), 13u);
    color = vec3(0.62 + 0.34 * top) * (0.88 + 0.2 * own) * (0.9 + 0.2 * hair);
    rough = 0.9;
    height = 0.12 * top + 0.02 * hair;
  } else if (uKind == 4) {
    // The sawn top of a tree: rings around the middle, cracks from drying and the marks of the saw.
    vec2 q = uv - 0.5;
    float a = atan(q.y, q.x), r = length(q);
    float bent = r * (1.0 + 0.07 * sin(a * 2.0 + 0.8) + 0.035 * sin(a * 5.0 + 2.0)) + 0.012 * cloud(uv, ivec2(9), 4, 3u);
    float ring = bent * 62.0 + 1.6 * noise(vec2(bent * 3.0, 0.5), ivec2(8, 1), 5u);
    float year = fract(ring), late = smoothstep(0.3, 0.92, year) * (1.0 - smoothstep(0.92, 1.0, year));
    float own = chance(ivec2(int(floor(ring)), 0), ivec2(997, 1), 11u);
    float turn = (a / 6.28318530718 + 0.5) + 0.012 * cloud(uv, ivec2(14), 3, 17u);
    float split = 0.0;
    for (int i = 0; i < 9; i++) {
      float at = (float(i) + chance(ivec2(i, 2), ivec2(99), 19u)) / 9.0, from = 0.05 + 0.3 * chance(ivec2(i, 3), ivec2(99), 23u);
      float off = abs(fract(turn - at + 0.5) - 0.5) * r * 6.283;
      split = max(split, (1.0 - smoothstep(0.0, 0.0012 + 0.006 * max(0.0, r - from), off)) * smoothstep(from, from + 0.04, r));
    }
    float saw = cloud(vec2(uv.x * 0.96 + uv.y * 0.28, uv.y * 0.96 - uv.x * 0.28), ivec2(6, 260), 2, 29u);
    float fibre = cloud(uv, ivec2(380), 2, 31u);
    vec3 heart = vec3(0.36, 0.205, 0.105), sap = vec3(0.56, 0.40, 0.245);
    color = mix(heart, sap, smoothstep(0.16, 0.34, bent + 0.03 * cloud(uv, ivec2(7), 3, 37u)));
    color *= (1.0 - 0.42 * late * (0.6 + 0.6 * own)) * (0.82 + 0.36 * fibre) * (0.9 + 0.2 * saw);
    color = mix(color, vec3(dot(color, vec3(0.333))) * vec3(0.95, 0.9, 0.82), 0.35);
    color *= 1.0 - 0.88 * split;
    rough = 0.74;
    height = 0.25 * saw + 0.1 * late + 0.06 * fibre - 2.4 * split;
  } else if (uKind == 5) {
    // Bark: long plates with deep gaps. It runs up along y.
    vec2 w = uv + vec2(cloud(uv, ivec2(6, 4), 3, 3u) - 0.5, cloud(uv, ivec2(6, 4), 3, 4u) - 0.5) * vec2(0.08, 0.16);
    vec3 plate = cells(w, ivec2(14, 5), 7u);
    float gap = smoothstep(0.0, 0.34, plate.y - plate.x);
    float rugged = cloud(w, ivec2(40, 16), 5, 11u), flake = cloud(w, ivec2(24, 90), 3, 13u);
    color = mix(vec3(0.055, 0.038, 0.027), mix(vec3(0.19, 0.145, 0.105), vec3(0.28, 0.25, 0.21), rugged), gap * (0.55 + 0.45 * flake));
    float lichen = smoothstep(0.60, 0.72, cloud(uv, ivec2(9), 5, 17u)) * gap;
    color = mix(color, vec3(0.18, 0.21, 0.085), 0.65 * lichen);
    rough = 0.92;
    height = 4.5 * gap * (0.7 + 0.3 * rugged) + 1.6 * flake * gap;
  } else if (uKind == 6) {
    // Moss and forest floor.
    vec3 tuft = cells(uv + 0.012 * cloud(uv, ivec2(30), 3, 3u), ivec2(60), 5u), leaf = cells(uv, ivec2(230), 9u);
    float mound = 1.0 - smoothstep(0.0, 0.9, tuft.x), tip = 1.0 - smoothstep(0.0, 0.8, leaf.x);
    float earth = smoothstep(0.56, 0.70, cloud(uv, ivec2(6), 5, 21u));
    color = mix(vec3(0.045, 0.075, 0.018), vec3(0.20, 0.26, 0.055), tip * mound * (0.6 + 0.6 * tuft.z));
    color = mix(color, vec3(0.085, 0.055, 0.032) * (0.6 + 0.9 * leaf.z), earth);
    rough = 0.95;
    height = mix(4.0 * mound + 1.2 * tip, 1.5 * tip, earth);
  } else {
    // Cast concrete with its little air holes.
    float stain = cloud(uv, ivec2(5), 6, 3u), sand = cloud(uv, ivec2(220), 3, 5u);
    vec3 hole = cells(uv, ivec2(26), 7u);
    float pit = (1.0 - smoothstep(0.04 + 0.13 * hole.z, 0.07 + 0.15 * hole.z, hole.x)) * step(0.62, hole.z);
    color = vec3(0.40, 0.395, 0.38) * (0.68 + 0.5 * stain) * (0.9 + 0.2 * sand) * (1.0 - 0.6 * pit);
    rough = 0.78;
    height = 0.12 * sand + 0.25 * stain - 1.6 * pit;
  }
  result = uPart == 0 ? vec4(sqrt(clamp(color, 0.0, 1.0)), clamp(rough * 0.5, 0.0, 1.0)) : vec4(height, 0.0, 0.0, 1.0);
}
`;

const RELIEF = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uHeight;
uniform float uSize, uTile;
out vec4 outRelief;
float at(ivec2 p) { int n = int(uSize); return texelFetch(uHeight, ((p % n) + n) % n, 0).r; }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float texel = uTile / uSize;
  vec2 slope = vec2(at(p + ivec2(1, 0)) - at(p - ivec2(1, 0)), at(p + ivec2(0, 1)) - at(p - ivec2(0, 1))) / (2.0 * texel);
  float here = at(p), around = 0.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996, r = 1.5 + float(i);
    around += at(p + ivec2(vec2(cos(a), sin(a)) * r));
  }
  float low = max(around / 12.0 - here, 0.0) / (6.0 * texel);
  outRelief = vec4(clamp(-slope, -1.0, 1.0) * 0.5 + 0.5, 1.0 / (1.0 + 1.4 * low), 1.0);
}
`;

export function link(gl: WebGL2RenderingContext, fragment: string) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, COVER], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  return program;
}

/** Waits for a program without freezing the page where the browser offers that, then checks it. */
export async function linked(gl: WebGL2RenderingContext, program: WebGLProgram) {
  const parallel = gl.getExtension('KHR_parallel_shader_compile');
  while (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) await new Promise((r) => setTimeout(r, 15));
  if (gl.isContextLost() || gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  const log = gl.getAttachedShaders(program)!.map((s) => gl.getShaderInfoLog(s)).join('\n');
  console.error(log || gl.getProgramInfoLog(program));
  throw new Error('This graphics card could not run the renderer.');
}

export class Painter {
  private gl: WebGL2RenderingContext;
  private programs: [WebGLProgram, WebGLProgram];

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.programs = [link(gl, PAINT), link(gl, RELIEF)];
  }

  /** Paints the wanted textures into one stack, two layers for each: colour with roughness, then bumps. */
  async paint(wanted: { name: TextureName; tile: number }[], size: number): Promise<WebGLTexture> {
    const { gl } = this;
    const stack = gl.createTexture();
    const levels = Math.log2(size) + 1;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, stack);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, size, size, Math.max(1, wanted.length) * 2);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (!wanted.length) return stack;
    const [paint, relief] = await Promise.all(this.programs.map((p) => linked(gl, p)));

    const height = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, height);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const target = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.viewport(0, 0, size, size);
    gl.disable(gl.SCISSOR_TEST);
    wanted.forEach(({ name, tile }, i) => {
      gl.useProgram(paint);
      gl.uniform1i(gl.getUniformLocation(paint, 'uKind'), TEXTURES.indexOf(name));
      gl.uniform1f(gl.getUniformLocation(paint, 'uSize'), size);
      gl.uniform1i(gl.getUniformLocation(paint, 'uPart'), 0);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, stack, 0, i * 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.uniform1i(gl.getUniformLocation(paint, 'uPart'), 1);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, height, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, stack, 0, i * 2 + 1);
      gl.useProgram(relief);
      gl.uniform1i(gl.getUniformLocation(relief, 'uHeight'), 0);
      gl.uniform1f(gl.getUniformLocation(relief, 'uSize'), size);
      gl.uniform1f(gl.getUniformLocation(relief, 'uTile'), tile);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, stack);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(target);
    gl.deleteTexture(height);
    return stack;
  }
}
