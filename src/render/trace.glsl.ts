/** Material record: how many RGBA texels each one takes in the material texture. */
export const MATERIAL_TEXELS = 5;
export const MAX_PANELS = 4;

/**
 * A path tracer in one fragment shader.
 *
 * Every step of the loop traces exactly one ray, either the next leg of the path or the check
 * whether a light can be seen. That keeps a single copy of the search code in the program, which
 * is what makes it compile in a couple of seconds instead of half a minute on Windows.
 */
export const TRACE = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
precision highp sampler2DArray;

/**
 * One output only: with several, the driver on Windows builds the whole program a second time at
 * the first drawing, and the browser stands still meanwhile. So paint and shape, which the noise
 * filter needs, are drawn by the same program in short rounds of their own.
 */
out vec4 result;
/** 0 draws the light, 1 the paint and distance, 2 the direction surfaces face. */
uniform int uPart;

uniform usampler2D uNodes;
uniform usampler2D uTriangles;
uniform sampler2D uCorners;
uniform sampler2D uMaterials;
uniform sampler2D uEnvironment;
uniform sampler2D uEnvironmentPicks;
uniform sampler2DArray uTextures;
/** The picture so far. New samples are averaged into it here, so no blending of floats is needed. */
uniform sampler2D uSoFar;

uniform vec2 uSize;
uniform uint uSample;
uniform uint uSeed;
uniform int uSteps;
uniform float uTextureSize;

uniform vec3 uEye, uRight, uUp, uForward;
uniform vec4 uFrame;
uniform float uLens, uFocus;

uniform mat4 uToModel;
uniform mat3 uFromModel;
uniform uint uSceneNode, uSceneTriangle;
uniform int uModelMaterial;
/** Layer height and line width as they appear in the scene, or 0 for a smooth model. */
uniform vec2 uLayer;
uniform vec4 uYaw;

uniform vec2 uEnvironmentTurn;
uniform vec3 uEnvironmentLight;
uniform vec3 uBackdrop;
uniform float uBackdropBlur;
uniform vec3 uSunDirection, uSunLight;
uniform float uSunCos;
uniform int uPanels;
uniform vec3 uPanelCorner[${MAX_PANELS}], uPanelU[${MAX_PANELS}], uPanelV[${MAX_PANELS}], uPanelLight[${MAX_PANELS}];
/** Chance of asking the surroundings, then the sun; the lamps share the rest. */
uniform vec2 uPick;

const float PI = 3.14159265359;
const float FAR = 1e9;

// --- Random numbers: shuffled, scrambled Sobol points, which settle much faster than plain noise ---

uint hash(uint x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x;
}
uint flip(uint x) {
  x = (x << 16) | (x >> 16);
  x = ((x & 0x00ff00ffu) << 8) | ((x & 0xff00ff00u) >> 8);
  x = ((x & 0x0f0f0f0fu) << 4) | ((x & 0xf0f0f0f0u) >> 4);
  x = ((x & 0x33333333u) << 2) | ((x & 0xccccccccu) >> 2);
  return ((x & 0x55555555u) << 1) | ((x & 0xaaaaaaaau) >> 1);
}
uint scramble(uint x, uint seed) {
  x += seed; x ^= x * 0x6c50b47cu; x ^= x * 0xb82f1e52u; x ^= x * 0xc7afe638u; x ^= x * 0x8d22f6e6u;
  return x;
}
uint pixelSeed;
uint dimension;
vec2 random2() {
  uint seed = hash(pixelSeed + dimension * 0x9e3779b9u);
  dimension++;
  uint index = flip(scramble(flip(uSample), seed));
  uint y = index;
  y ^= y >> 16; y ^= (y & 0xff00ff00u) >> 8; y ^= (y & 0xf0f0f0f0u) >> 4; y ^= (y & 0xccccccccu) >> 2; y ^= (y & 0xaaaaaaaau) >> 1;
  uvec2 bits = uvec2(flip(scramble(index, hash(seed ^ 0x1u))), flip(scramble(y, hash(seed ^ 0x2u))));
  return min(vec2(bits) * 2.3283064e-10, vec2(0.99999994));
}

// --- Small helpers ---

float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
float square(float x) { return x * x; }
mat3 basis(vec3 n) {
  float s = n.z >= 0.0 ? 1.0 : -1.0;
  float a = -1.0 / (s + n.z), b = n.x * n.y * a;
  return mat3(vec3(1.0 + s * n.x * n.x * a, s * b, -s * n.x), vec3(b, s + n.y * n.y * a, -n.y), n);
}
vec2 disc(vec2 u) {
  float r = sqrt(u.x), a = 6.28318530718 * u.y;
  return r * vec2(cos(a), sin(a));
}
float lump(vec2 p) {
  uvec2 q = uvec2(ivec2(floor(p)) + 32768);
  return float(hash(q.x + hash(q.y))) * 2.3283064e-10;
}

// --- Geometry ---

struct Hit { float t; int triangle; vec2 at; bool model; };

ivec2 cell(uint i) { return ivec2(int(i & 4095u), int(i >> 12)); }

/** Searches the scene, then the model in its own coordinates, for the first thing along a line. */
Hit trace(vec3 from, vec3 along, float limit) {
  Hit hit = Hit(limit, -1, vec2(0.0), false);
  uint stack[42];
  int depth = 0;
  bool model = false;
  vec3 o = from, d = along;
  uint firstNode = uSceneNode, firstTriangle = uSceneTriangle, node = 0u;
  vec3 inverse = 1.0 / mix(d, vec3(1e-20), equal(d, vec3(0.0)));
  for (int guard = 0; guard < 16384; guard++) {
    ivec2 at = cell((firstNode + node) * 2u);
    uvec4 a = texelFetch(uNodes, at, 0), b = texelFetch(uNodes, at + ivec2(1, 0), 0);
    vec3 t0 = (uintBitsToFloat(a.xyz) - o) * inverse, t1 = (uintBitsToFloat(uvec3(a.w, b.xy)) - o) * inverse;
    vec3 lo = min(t0, t1), hi = max(t0, t1);
    if (max(max(lo.x, lo.y), max(lo.z, 0.0)) <= min(min(hi.x, hi.y), min(hi.z, hit.t)) * 1.0000004) {
      if ((b.w >> 16) == 0xffffu) {
        uint first = firstTriangle + b.z, count = b.w & 0xffffu;
        for (uint i = 0u; i < count; i++) {
          uint k = (first + i) * 3u;
          vec3 p = uintBitsToFloat(texelFetch(uTriangles, cell(k), 0).xyz);
          vec3 e1 = uintBitsToFloat(texelFetch(uTriangles, cell(k + 1u), 0).xyz) - p;
          vec3 e2 = uintBitsToFloat(texelFetch(uTriangles, cell(k + 2u), 0).xyz) - p;
          vec3 n = cross(e1, e2);
          float inv = -1.0 / dot(d, n);
          vec3 ao = o - p, dao = cross(ao, d);
          float u = dot(e2, dao) * inv, v = -dot(e1, dao) * inv, t = dot(ao, n) * inv;
          if (t > 0.0 && t < hit.t && u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001) {
            hit.t = t;
            hit.triangle = int(first + i);
            hit.at = vec2(u, v);
            hit.model = model;
          }
        }
      } else {
        bool forwards = (b.w == 0u ? d.x : b.w == 1u ? d.y : d.z) >= 0.0;
        uint left = node + 1u, right = node + b.z;
        stack[depth++] = forwards ? right : left;
        node = forwards ? left : right;
        continue;
      }
    }
    if (depth > 0) {
      node = stack[--depth];
    } else if (!model) {
      model = true;
      o = (uToModel * vec4(from, 1.0)).xyz;
      d = mat3(uToModel) * along;
      inverse = 1.0 / mix(d, vec3(1e-20), equal(d, vec3(0.0)));
      firstNode = 0u;
      firstTriangle = 0u;
      node = 0u;
    } else break;
  }
  return hit;
}

// --- Surfaces ---

struct Surface {
  vec3 color;
  float roughness, metal, coat, coatRoughness, clear, leaf;
  vec3 absorb;
  vec3 f0;
  /** Chance of following the coat, the base reflection, the diffuse part and light passing through a leaf. */
  vec4 chance;
};

vec4 material(int id, int part) { return texelFetch(uMaterials, ivec2(part, id), 0); }

float schlick(float c) { float m = 1.0 - clamp(c, 0.0, 1.0); return m * m * m * m * m; }

void weigh(inout Surface s, float nv) {
  s.f0 = mix(vec3(0.04), s.color, s.metal);
  float coat = s.coat * (0.04 + 0.96 * schlick(nv));
  float base = luminance(s.f0 + (1.0 - s.f0) * schlick(nv) * (1.0 - 0.6 * s.roughness));
  float rest = luminance(s.color) * (1.0 - s.metal) * (1.0 - base);
  vec4 c = vec4(coat, (1.0 - coat) * base, (1.0 - coat) * rest * (1.0 - s.leaf), (1.0 - coat) * rest * s.leaf);
  c.xy = max(c.xy, vec2(s.coat > 0.0 ? 0.08 : 0.0, 0.08));
  s.chance = c / max(c.x + c.y + c.z + c.w, 1e-6);
}

float spread(float nh, float a2) { return a2 / (PI * square(nh * nh * (a2 - 1.0) + 1.0)); }
float mask(float nl, float nv, float a2) {
  return 0.5 / max(nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2), 1e-7);
}
float reflectChance(float nh, float nv, float a2) {
  return spread(nh, a2) / max(2.0 * (nv + sqrt(a2 + (1.0 - a2) * nv * nv)), 1e-7);
}
vec3 facet(vec3 v, float a, vec2 u) {
  vec3 w = normalize(vec3(a * v.xy, v.z));
  float phi = 6.28318530718 * u.x, z = (1.0 - u.y) * (1.0 + w.z) - w.z, r = sqrt(clamp(1.0 - z * z, 0.0, 1.0));
  vec3 h = vec3(r * cos(phi), r * sin(phi), z) + w;
  return normalize(vec3(a * h.xy, max(h.z, 1e-6)));
}

/** Light carried from wi to wo, already times the cosine, and the chance density of picking wi. */
vec4 respond(Surface s, vec3 wo, vec3 wi) {
  float nv = max(wo.z, 1e-4);
  if (wi.z <= 0.0) {
    float c = -wi.z / PI;
    return vec4(s.color * s.leaf * (1.0 - s.metal) * c, s.chance.w * c);
  }
  float nl = wi.z;
  vec3 h = normalize(wo + wi);
  float nh = clamp(h.z, 0.0, 1.0), vh = clamp(dot(wo, h), 0.0, 1.0);
  float a = square(s.roughness), a2 = a * a, c2 = square(square(s.coatRoughness));
  vec3 f = s.f0 + (1.0 - s.f0) * schlick(vh);
  float coat = s.coat * (0.04 + 0.96 * schlick(vh));
  vec3 base = spread(nh, a2) * mask(nl, nv, a2) * f;
  base += (1.0 - f) * (1.0 - s.metal) * (1.0 - s.leaf) * (1.0 - s.clear) * s.color / PI;
  base *= 1.0 - coat;
  if (s.coat > 0.0) base += spread(nh, c2) * mask(nl, nv, c2) * coat;
  float p = s.chance.y * reflectChance(nh, nv, a2) + s.chance.z * nl / PI;
  if (s.coat > 0.0) p += s.chance.x * reflectChance(nh, nv, c2);
  return vec4(base * nl, p);
}

// --- Lights ---

vec2 environmentAt(vec3 d) {
  vec3 e = vec3(d.x * uEnvironmentTurn.x - d.y * uEnvironmentTurn.y, d.x * uEnvironmentTurn.y + d.y * uEnvironmentTurn.x, d.z);
  return vec2(atan(e.y, e.x) / 6.28318530718 + 0.5, acos(clamp(e.z, -1.0, 1.0)) / PI);
}
vec3 environmentToward(vec2 uv) {
  float a = (uv.x - 0.5) * 6.28318530718, b = uv.y * PI;
  vec3 e = vec3(cos(a) * sin(b), sin(a) * sin(b), cos(b));
  return vec3(e.x * uEnvironmentTurn.x + e.y * uEnvironmentTurn.y, -e.x * uEnvironmentTurn.y + e.y * uEnvironmentTurn.x, e.z);
}
float sunChance() { return 1.0 / (6.28318530718 * (1.0 - uSunCos)); }
float balance(float a, float b) { return a * a / max(a * a + b * b, 1e-12); }

// --- Camera and paths ---

void main() {
  uvec2 pixel = uvec2(gl_FragCoord.xy);
  pixelSeed = hash(pixel.x + hash(pixel.y + hash(uSeed)));
  dimension = 0u;

  vec2 j = random2() * 2.0 - 1.0;
  j = sign(j) * (1.0 - sqrt(1.0 - abs(j)));
  vec2 at = mix(uFrame.xy, uFrame.zw, (gl_FragCoord.xy + j) / uSize);
  vec3 d = uForward + uRight * at.x + uUp * at.y;
  vec2 lens = disc(random2()) * uLens;
  vec3 o = uEye + uRight * lens.x + uUp * lens.y;
  d = normalize(uEye + d * uFocus - o);

  float pixelSize = (uFrame.z - uFrame.x) / uSize.x;
  vec3 light = vec3(0.0), carried = vec3(1.0);
  vec3 albedo = vec3(1.0), facing = -d;
  float reach = 0.0, chosen = 0.0, travelled = 0.0, blur = 0.0;
  bool direct = true, first = true;

  bool checking = false, over = false;
  vec3 waiting = vec3(0.0), nextO = vec3(0.0), nextD = vec3(0.0);
  float limit = FAR;
  int bounce = 0;

  for (int step = 0; step < uSteps; step++) {
    Hit hit = trace(o, d, limit);

    if (checking) {
      bool clear = hit.triangle < 0;
      if (!clear) {
        // Clear resin lets most light through, so its shadow is tinted rather than black.
        int id = hit.model ? uModelMaterial : int(texelFetch(uCorners, cell((uint(hit.triangle) - uSceneTriangle) * 3u), 0).z);
        vec4 m2 = material(id, 2);
        if (m2.x > 0.5) {
          waiting *= mix(vec3(0.75), material(id, 0).rgb, 0.45);
          o += d * (hit.t + 1e-3);
          limit -= hit.t + 1e-3;
          if (luminance(waiting) > 1e-4 && limit > 0.0) continue;
        }
      }
      if (clear) light += waiting;
      checking = false;
      if (over) break;
      o = nextO;
      d = nextD;
      limit = FAR;
      continue;
    }

    // Lamps and windows are seen in reflections, but never by the camera itself.
    int lamp = -1;
    float lampAt = hit.t;
    if (!first) {
      for (int i = 0; i < uPanels; i++) {
        vec3 n = cross(uPanelU[i], uPanelV[i]);
        float facingLamp = dot(d, n);
        if (facingLamp >= 0.0) continue;
        float t = dot(uPanelCorner[i] - o, n) / facingLamp;
        vec3 q = o + d * t - uPanelCorner[i];
        float u = dot(q, uPanelU[i]) / dot(uPanelU[i], uPanelU[i]), v = dot(q, uPanelV[i]) / dot(uPanelV[i], uPanelV[i]);
        if (t > 0.0 && t < lampAt && u >= 0.0 && u <= 1.0 && v >= 0.0 && v <= 1.0) { lamp = i; lampAt = t; }
      }
    }
    if (lamp >= 0) {
      vec3 n = cross(uPanelU[lamp], uPanelV[lamp]);
      float area = length(n);
      float p = (1.0 - uPick.x - uPick.y) / float(uPanels) * lampAt * lampAt / max(-dot(d, n), 1e-9);
      light += carried * uPanelLight[lamp] * (direct ? 1.0 : balance(chosen, p));
      break;
    }

    if (hit.triangle < 0) {
      if (first) {
        // The photo behind the scene is small; spreading it like an out of focus lens hides that.
        vec3 b = normalize(d + basis(d) * vec3(disc(random2()) * uBackdropBlur, 0.0));
        vec3 seen = textureLod(uEnvironment, environmentAt(b), 0.0).rgb * uBackdrop;
        light += seen;
        albedo = vec3(1.0);
        break;
      }
      vec4 e = textureLod(uEnvironment, environmentAt(d), 0.0);
      vec3 got = carried * e.rgb * uEnvironmentLight * (direct ? 1.0 : balance(chosen, e.a * uPick.x));
      if (dot(d, uSunDirection) > uSunCos) got += carried * uSunLight * (direct ? 1.0 : balance(chosen, sunChance() * uPick.y));
      light += bounce > 0 ? got * min(1.0, 12.0 / max(luminance(got), 1e-6)) : got;
      break;
    }

    // --- What was hit ---
    uint k = uint(hit.triangle) * 3u;
    uvec4 c0 = texelFetch(uTriangles, cell(k), 0), c1 = texelFetch(uTriangles, cell(k + 1u), 0), c2 = texelFetch(uTriangles, cell(k + 2u), 0);
    vec3 p0 = uintBitsToFloat(c0.xyz), p1 = uintBitsToFloat(c1.xyz), p2 = uintBitsToFloat(c2.xyz);
    vec3 w = vec3(1.0 - hit.at.x - hit.at.y, hit.at);
    vec3 flat_ = cross(p1 - p0, p2 - p0);
    mat3 packed = mat3(1.0);
    for (int i = 0; i < 3; i++) {
      vec2 f = unpackSnorm2x16(i == 0 ? c0.w : i == 1 ? c1.w : c2.w);
      vec3 n = vec3(f, 1.0 - abs(f.x) - abs(f.y));
      float t = max(-n.z, 0.0);
      n.xy -= mix(vec2(-t), vec2(t), greaterThanEqual(n.xy, vec2(0.0)));
      packed[i] = normalize(n);
    }
    vec3 normal = packed * w;
    vec3 p = o + d * hit.t;
    // Where the rounded surface would be that these flat pieces stand for. Shadow checks start from
    // there, or the edge of the shade would show every single piece.
    vec3 q = p0 * w.x + p1 * w.y + p2 * w.z;
    vec3 puff = -(w.x * min(0.0, dot(q - p0, packed[0])) * packed[0] + w.y * min(0.0, dot(q - p1, packed[1])) * packed[1] + w.z * min(0.0, dot(q - p2, packed[2])) * packed[2]);
    if (hit.model) {
      flat_ = uFromModel * flat_;
      normal = uFromModel * normal;
      puff = uFromModel * puff / dot(uFromModel[0], uFromModel[0]);
    }
    flat_ = normalize(flat_);
    normal = normalize(normal);
    bool inside = dot(flat_, d) > 0.0;
    if (inside) { flat_ = -flat_; normal = -normal; puff = vec3(0.0); }
    if (dot(normal, flat_) < 0.0) normal = flat_;
    vec3 round_ = normal;
    travelled += hit.t;
    float foot = travelled * pixelSize / max(-dot(d, flat_), 0.25) + blur;

    int id = uModelMaterial;
    vec2 uv = vec2(0.0);
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    if (!hit.model) {
      uint own = k - uSceneTriangle * 3u;
      vec4 a = texelFetch(uCorners, cell(own), 0), b = texelFetch(uCorners, cell(own + 1u), 0), c = texelFetch(uCorners, cell(own + 2u), 0);
      id = int(a.z);
      uv = a.xy * w.x + b.xy * w.y + c.xy * w.z;
      vec2 u1 = b.xy - a.xy, u2 = c.xy - a.xy;
      tangent = (p1 - p0) * u2.y - (p2 - p0) * u1.y;
      if (u1.x * u2.y - u2.x * u1.y < 0.0) tangent = -tangent;
      if (dot(tangent, tangent) < 1e-12) tangent = abs(normal.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    }
    vec4 m0 = material(id, 0), m1 = material(id, 1), m2 = material(id, 2), m3 = material(id, 3), m4 = material(id, 4);
    Surface s;
    s.color = m0.rgb;
    s.roughness = m0.a;
    s.metal = m1.x;
    s.coat = m1.y;
    s.coatRoughness = m1.z;
    s.leaf = m1.w;
    s.clear = m2.x;
    s.absorb = m3.rgb;

    if (m2.y >= 0.0) {
      // Textures are laid out in millimetres, m2.z to a tile.
      float level = log2(max(foot * uTextureSize / m2.z, 1.0));
      vec4 t = textureLod(uTextures, vec3(uv / m2.z, m2.y), level);
      vec4 n = textureLod(uTextures, vec3(uv / m2.z, m2.y + 1.0), level);
      s.color *= t.rgb * t.rgb;
      s.roughness = clamp(s.roughness * t.a * 2.0, 0.04, 1.0);
      tangent = normalize(tangent - normal * dot(tangent, normal));
      vec2 tilt = (n.xy * 2.0 - 1.0) * m2.w;
      normal = normalize(normal + tangent * tilt.x + cross(normal, tangent) * tilt.y);
      s.color *= mix(1.0, n.z, 0.85);
    }
    if (m4.a > 0.0) {
      // Wound filament, page edges and the like: plain ridges along one direction.
      float r = fract(uv.y / m4.a) * 2.0 - 1.0;
      vec3 b = normalize(cross(normal, normalize(tangent - normal * dot(tangent, normal))));
      normal = normalize(normal + b * r * abs(r) * 0.9);
      s.color *= 1.0 - 0.55 * pow(abs(r), 6.0);
    }

    if (hit.model && uLayer.x > 0.0) {
      vec3 up = vec3(0.0, 0.0, 1.0);
      float side = sqrt(max(0.0, 1.0 - normal.z * normal.z));
      vec2 local = vec2(dot(p.xy, uYaw.xy), dot(p.xy, uYaw.zw));
      float ridge, n;
      vec3 across;
      if (side > 0.12) {
        ridge = p.z / uLayer.x;
        across = up;
        n = lump(vec2(floor(ridge), 7.0));
        // A nozzle never moves perfectly evenly along a wall.
        n += 0.5 * sin(dot(local, vec2(0.9, 1.3)) / uLayer.y * 0.21 + n * 40.0);
      } else {
        // Flat tops are filled with diagonal lines.
        vec2 diagonal = vec2(0.70710678);
        ridge = dot(local, diagonal) / uLayer.y;
        across = normalize(vec3(uYaw.xy * diagonal.x + uYaw.zw * diagonal.y, 0.0));
        n = lump(vec2(floor(ridge), 3.0));
      }
      float r = fract(ridge) * 2.0 - 1.0;
      float deep = side > 0.12 ? 0.95 * side : 0.42;
      normal = normalize(normal + across * (sign(r) * pow(abs(r), 1.6) * deep + (n - 0.5) * 0.07 * deep));
      s.color *= (1.0 - 0.42 * deep * pow(abs(r), 7.0)) * (0.975 + 0.05 * n);
      s.roughness = clamp(s.roughness + 0.1 * (n - 0.5), 0.05, 1.0);
    }
    // Bumps must not turn a surface away from the eye.
    float away = dot(normal, d);
    if (away > -0.02) normal = normalize(normal - d * (away + 0.02));

    if (s.clear > 0.0 && inside) carried *= exp(-s.absorb * hit.t);
    light += carried * m3.a * m4.rgb;

    if (first) {
      albedo = s.clear > 0.5 ? vec3(1.0) : mix(s.color, vec3(1.0), s.metal * 0.5);
      facing = normal;
      reach = hit.t;
      first = false;
      if (uPart > 0) break;
    }

    float lift = 2e-4 + 3e-6 * max(max(abs(p.x), abs(p.y)), abs(p.z));
    bounce++;

    vec2 choice = random2();
    if (s.clear > 0.0 && choice.x < s.clear) {
      // Clear resin: part of the light bounces off, the rest bends and goes in.
      mat3 f = basis(normal);
      vec3 v = -d * f;
      vec3 h = f * facet(vec3(v.xy, max(v.z, 1e-4)), max(square(s.roughness), 1e-4), random2());
      float eta = inside ? 1.5 : 1.0 / 1.5;
      float c = clamp(-dot(d, h), 0.0, 1.0), t2 = 1.0 - eta * eta * (1.0 - c * c);
      float back = 1.0;
      if (t2 > 0.0) {
        float ct = sqrt(t2);
        float rs = (eta * c - ct) / (eta * c + ct), rp = (c - eta * ct) / (c + eta * ct);
        back = 0.5 * (rs * rs + rp * rp);
      }
      if (choice.y < back) { d = reflect(d, h); o = p + flat_ * lift; if (dot(d, flat_) < 0.0) d = reflect(d, flat_); }
      else { carried *= s.color; d = normalize(refract(d, h, eta)); o = p - flat_ * lift; if (dot(d, flat_) > 0.0) d = reflect(d, flat_); }
      direct = true;
      limit = FAR;
      continue;
    }

    mat3 frame = basis(normal);
    vec3 wo = -d * frame;
    wo.z = max(wo.z, 1e-3);
    weigh(s, wo.z);

    // --- Light coming straight from a lamp, the sun or the surroundings ---
    vec3 toLight = vec3(0.0), shine = vec3(0.0);
    float lightChance = 0.0, lightAt = FAR;
    vec2 pick = random2(), u = random2();
    if (pick.x < uPick.x) {
      vec2 size = vec2(textureSize(uEnvironment, 0));
      vec2 texel = texelFetch(uEnvironmentPicks, ivec2(int(u.x * 256.0), int(u.y * 256.0)), 0).xy;
      vec2 e = (texel + random2()) / size;
      toLight = environmentToward(e);
      vec4 seen = textureLod(uEnvironment, e, 0.0);
      shine = seen.rgb * uEnvironmentLight;
      lightChance = seen.a * uPick.x;
    } else if (pick.x < uPick.x + uPick.y) {
      float z = 1.0 - u.x * (1.0 - uSunCos), r = sqrt(max(0.0, 1.0 - z * z)), a = 6.28318530718 * u.y;
      toLight = basis(uSunDirection) * vec3(r * cos(a), r * sin(a), z);
      shine = uSunLight;
      lightChance = sunChance() * uPick.y;
    } else if (uPanels > 0) {
      int i = min(int(pick.y * float(uPanels)), uPanels - 1);
      vec3 q = uPanelCorner[i] + uPanelU[i] * u.x + uPanelV[i] * u.y - p;
      vec3 n = cross(uPanelU[i], uPanelV[i]);
      float far2 = dot(q, q);
      lightAt = sqrt(far2);
      toLight = q / lightAt;
      float facingLamp = -dot(toLight, n);
      if (facingLamp > 0.0) {
        shine = uPanelLight[i];
        lightChance = (1.0 - uPick.x - uPick.y) / float(uPanels) * far2 / facingLamp;
      }
    }

    // --- The next leg of the path ---
    vec2 lobe = random2(), r = random2();
    vec3 wi;
    if (lobe.x < s.chance.x) wi = reflect(-wo, facet(wo, max(square(s.coatRoughness), 1e-3), r));
    else if (lobe.x < s.chance.x + s.chance.y) wi = reflect(-wo, facet(wo, max(square(s.roughness), 1e-3), r));
    else {
      vec2 q = disc(r);
      wi = vec3(q, sqrt(max(0.0, 1.0 - r.x)));
      if (lobe.x >= s.chance.x + s.chance.y + s.chance.z) wi.z = -wi.z;
    }

    vec3 reachLight = vec3(0.0), onward = vec3(0.0);
    float onwardChance = 0.0;
    for (int way = 0; way < 2; way++) {
      vec3 dir = way == 0 ? toLight * frame : wi;
      if (way == 0 && lightChance <= 0.0) continue;
      vec4 f = respond(s, wo, dir);
      if (way == 0) {
        reachLight = carried * f.rgb * shine * balance(lightChance, f.a) / lightChance;
      } else {
        onward = f.rgb / max(f.a, 1e-7);
        onwardChance = f.a;
      }
    }
    if (bounce > 1) reachLight *= min(1.0, 12.0 / max(luminance(reachLight), 1e-6));

    vec3 base = p + flat_ * lift;
    nextD = normalize(frame * wi);
    nextO = dot(nextD, round_) > 0.0 ? base + puff : p - flat_ * lift;
    // A bumped surface can send light into itself; such paths carry nothing.
    over = onwardChance <= 0.0 || (dot(nextD, round_) <= 0.0 && wi.z > 0.0);
    carried *= onward;
    chosen = onwardChance;
    direct = false;
    blur += foot * (s.roughness > 0.3 ? 6.0 : 1.0);
    if (bounce > 2) {
      float keep = clamp(max(carried.r, max(carried.g, carried.b)), 0.05, 0.95);
      if (random2().x > keep) over = true;
      else carried /= keep;
    }

    if (luminance(reachLight) > 1e-5) {
      waiting = reachLight;
      checking = true;
      bool lit = dot(toLight, round_) > 0.0;
      o = lit ? base + puff : p - flat_ * lift;
      // Light from behind only counts for thin leaves.
      if (!lit && s.leaf <= 0.0) { checking = false; }
      else {
        d = toLight;
        limit = lightAt < FAR ? lightAt * 0.9995 : FAR;
        continue;
      }
    }
    if (over) break;
    o = nextO;
    d = nextD;
    limit = FAR;
  }

  if (any(isnan(light)) || any(isinf(light))) light = vec3(0.0);
  float plain = luminance(light / max(albedo, vec3(0.03)));
  result = uPart == 0 ? vec4(light, min(plain * plain, 60000.0)) : uPart == 1 ? vec4(albedo, min(reach, 60000.0)) : vec4(facing, 0.0);
  if (uSample > 0u) result = mix(texelFetch(uSoFar, ivec2(gl_FragCoord.xy), 0), result, 1.0 / float(uSample + 1u));
}
`;

export const COVER = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

/** Splits the picture into paint and light, and works out how unsure each pixel still is. */
export const PREPARE = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uColor, uAlbedo;
uniform float uSamples;
out vec4 result;
float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy), last = textureSize(uColor, 0) - 1;
  vec4 c = texelFetch(uColor, at, 0);
  vec3 light = c.rgb / max(texelFetch(uAlbedo, at, 0).rgb, vec3(0.03));
  float l = luminance(light);
  float unsure = max(c.a - l * l, 0.0);
  if (uSamples < 12.0) {
    // Too few samples to judge a pixel by itself, so ask its neighbours.
    float m1 = 0.0, m2 = 0.0;
    for (int y = -3; y <= 3; y++) for (int x = -3; x <= 3; x++) {
      ivec2 q = clamp(at + ivec2(x, y), ivec2(0), last);
      float v = luminance(texelFetch(uColor, q, 0).rgb / max(texelFetch(uAlbedo, q, 0).rgb, vec3(0.03)));
      m1 += v; m2 += v * v;
    }
    m1 /= 49.0; m2 /= 49.0;
    unsure = max(unsure, max(m2 - m1 * m1, 0.0) * uSamples);
  }
  result = vec4(light, unsure / uSamples);
}
`;

/** One pass of an edge-avoiding blur that only touches what is still noisy. */
export const SMOOTH = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uLight, uAlbedo, uNormal;
uniform int uStride;
out vec4 result;
float luminance(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy), last = textureSize(uLight, 0) - 1;
  vec4 c = texelFetch(uLight, at, 0);
  vec4 a = texelFetch(uAlbedo, at, 0);
  vec3 n = texelFetch(uNormal, at, 0).xyz;
  float around = 0.0, total = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    float k = (2.0 - abs(float(x))) * (2.0 - abs(float(y)));
    around += k * texelFetch(uLight, clamp(at + ivec2(x, y), ivec2(0), last), 0).a;
    total += k;
  }
  float loose = 1.0 / (2.6 * sqrt(max(around / total, 0.0)) + 1e-5);
  float l = luminance(c.rgb), depth = 1.0 / (a.a * 0.02 * float(uStride) + 1e-3);
  vec3 sum = vec3(0.0);
  float unsure = 0.0, weight = 0.0;
  const float taps[3] = float[3](0.375, 0.25, 0.0625);
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    ivec2 q = at + ivec2(x, y) * uStride;
    if (any(lessThan(q, ivec2(0))) || any(greaterThan(q, last))) continue;
    vec4 e = texelFetch(uLight, q, 0), b = texelFetch(uAlbedo, q, 0);
    vec3 m = texelFetch(uNormal, q, 0).xyz;
    vec3 paint = b.rgb - a.rgb, turn = m - n;
    float w = taps[abs(x)] * taps[abs(y)]
      * exp(-abs(luminance(e.rgb) - l) * loose - abs(b.a - a.a) * depth - dot(paint, paint) * 60.0 - dot(turn, turn) * 14.0);
    sum += e.rgb * w;
    unsure += e.a * w * w;
    weight += w;
  }
  result = vec4(sum / weight, unsure / (weight * weight));
}
`;

/** Puts paint and light back together and develops the result like a photo. */
export const DEVELOP = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uLight, uAlbedo;
uniform vec2 uSize;
uniform vec4 uGrade, uWindow;
out vec4 result;
vec3 agx(vec3 c) {
  const mat3 into = mat3(0.842479062253094, 0.0423282422610123, 0.0423756549057051, 0.0784335999999992, 0.878468636469772, 0.0784336, 0.0792237451477643, 0.0791661274605434, 0.879142973793104);
  const mat3 outOf = mat3(1.19687900512017, -0.0528968517574562, -0.0529716355144438, -0.0980208811401368, 1.15190312990417, -0.0980434501171241, -0.0990297440797205, -0.0989611768448433, 1.15107367264116);
  c = into * max(c, 0.0);
  c = clamp((log2(max(c, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 c2 = c * c, c4 = c2 * c2;
  c = 15.5 * c4 * c2 - 40.14 * c4 * c + 31.96 * c4 - 6.868 * c2 * c + 0.4298 * c2 + 0.1191 * c - 0.00232;
  // A little contrast and colour back, as a photographer would add.
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = pow(max(c, 0.0), vec3(uGrade.y));
  c = mix(vec3(l), c, uGrade.z);
  return pow(max(outOf * c, 0.0), vec3(2.2));
}
void main() {
  vec2 uv = uWindow.xy + (gl_FragCoord.xy / uSize) * uWindow.zw;
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(uLight, at, 0).rgb * max(texelFetch(uAlbedo, at, 0).rgb, vec3(0.03));
  vec2 q = uv - 0.5;
  c *= uGrade.x * (1.0 - uGrade.w * smoothstep(0.1, 0.6, dot(q, q) * 1.4));
  c = agx(c);
  c = mix(c * 12.92, 1.055 * pow(max(c, 1e-6), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  result = vec4(c + grain / 255.0, 1.0);
}
`;
