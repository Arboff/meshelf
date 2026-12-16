import { BufferAttribute, BufferGeometry, Color, Matrix3, Matrix4, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import type { Builder, Material, TextureName } from './build.ts';
import { PICKS, type Environment } from './environment.ts';
import { linked, link, Painter } from './textures.ts';
import { DEVELOP, MATERIAL_TEXELS, MAX_PANELS, PREPARE, SMOOTH, TRACE } from './trace.glsl.ts';

const ROW = 4096;

export interface Lamp {
  corner: [number, number, number];
  u: [number, number, number];
  v: [number, number, number];
  light: [number, number, number];
}

export interface Lighting {
  environment: Environment;
  /** Turns the surroundings around the vertical axis, in degrees. */
  turn: number;
  /** Tint and strength with which the surroundings light the scene, and with which the camera sees them. */
  ambient: [number, number, number];
  backdrop: [number, number, number];
  backdropBlur: number;
  sun?: { direction: [number, number, number]; light: [number, number, number]; size: number };
  lamps: Lamp[];
  exposure: number;
  contrast: number;
  saturation: number;
  vignette: number;
}

export interface View {
  eye: Vector3;
  right: Vector3;
  up: Vector3;
  forward: Vector3;
  /** Edges of the picture, left, bottom, right and top, as tangents from the middle of view. */
  frame: [number, number, number, number];
  /** Which part of the whole picture this is: left, bottom, width and height as shares. All of it unless given. */
  window?: [number, number, number, number];
  lens: number;
  focus: number;
  /** From the model's own coordinates into the scene. */
  model: Matrix4;
  yaw: number;
  /** Layer height and line width as they appear in the scene; zero for a smooth surface. */
  layer: [number, number];
}

export interface Solid {
  /** Nine numbers for each triangle, and as many for the normals. */
  positions: Float32Array;
  normals: Float32Array;
  bvh: MeshBVH;
  /** True for files whose faces point inwards. */
  inverted: boolean;
}

interface Packed {
  nodes: Uint32Array;
  nodeRows: number;
  triangles: Uint32Array;
  triangleRows: number;
  order: ArrayLike<number> | null;
  count: number;
}

const rows = (texels: number) => Math.max(1, Math.ceil(texels / ROW));

/** Lays the triangles out in the order of the search tree, each normal squeezed into 32 bits. */
function pack({ positions, normals, bvh, inverted }: Solid): Packed {
  const inner = bvh as unknown as { _roots: ArrayBuffer[]; _indirectBuffer: Uint32Array | Uint16Array | null };
  const root = new Uint32Array(inner._roots[0]);
  const nodeRows = rows((root.length / 8) * 2);
  const nodes = new Uint32Array(nodeRows * ROW * 4);
  nodes.set(root);
  const order = inner._indirectBuffer;
  const count = positions.length / 9;
  const triangleRows = rows(count * 3);
  const triangles = new Uint32Array(triangleRows * ROW * 4);
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  const flip = inverted ? -1 : 1;
  for (let t = 0, o = 0; t < count; t++) {
    const from = (order ? order[t] : t) * 9;
    for (let c = 0; c < 3; c++) {
      const p = from + (inverted ? 2 - c : c) * 3;
      triangles[o++] = bits[p];
      triangles[o++] = bits[p + 1];
      triangles[o++] = bits[p + 2];
      let x = normals[p] * flip, y = normals[p + 1] * flip;
      const z = normals[p + 2] * flip, sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
      x /= sum;
      y /= sum;
      if (z < 0) {
        const keep = x;
        x = (1 - Math.abs(y)) * (x >= 0 ? 1 : -1);
        y = (1 - Math.abs(keep)) * (y >= 0 ? 1 : -1);
      }
      triangles[o++] = (Math.round(x * 32767) & 0xffff) | (Math.round(y * 32767) << 16);
    }
  }
  return { nodes, nodeRows, triangles, triangleRows, order, count };
}

interface Targets {
  width: number;
  height: number;
  /** Light, paint and shape, each twice: samples go back and forth between the two. */
  parts: Sheet[][];
  smooth: Sheet[];
}
interface Sheet {
  texture: WebGLTexture;
  frame: WebGLFramebuffer;
}

/** Uniform setters by name, looked up once. */
class Program {
  private places = new Map<string, WebGLUniformLocation | null>();
  readonly handle: WebGLProgram;
  private gl: WebGL2RenderingContext;
  constructor(gl: WebGL2RenderingContext, source: string) {
    this.gl = gl;
    this.handle = link(gl, source);
  }
  ready() {
    return linked(this.gl, this.handle);
  }
  at(name: string) {
    if (!this.places.has(name)) this.places.set(name, this.gl.getUniformLocation(this.handle, name));
    return this.places.get(name)!;
  }
}

const IDEAL_TILE = 24;
/** Paint and shape hardly change after this many rounds. */
const SHAPE_ROUNDS = 40;

/**
 * Renders a model inside a scene by following light, sample after sample, so the picture starts
 * rough and settles. Work is cut into tiles that take a few hundredths of a second each, which
 * keeps the page responsive and slow graphics cards out of trouble.
 */
export class Tracer {
  readonly canvas = document.createElement('canvas');
  private gl: WebGL2RenderingContext;
  private trace: Program;
  private prepare: Program;
  private smooth: Program;
  private develop: Program;
  private textures: Record<'nodes' | 'triangles' | 'corners' | 'materials' | 'environment' | 'picks' | 'paint', WebGLTexture | null> = {
    nodes: null, triangles: null, corners: null, materials: null, environment: null, picks: null, paint: null,
  };
  private painter: Painter;
  private painted = '';
  private textureSize: number;
  private modelPack: Packed | null = null;
  private sceneNode = 0;
  private sceneTriangle = 0;
  private modelMaterial = 0;
  private lighting!: Lighting;
  private targets: Targets | null = null;
  private precise: boolean;
  private run = 0;
  /** Rows of pixels per tile, adjusted to the speed of the graphics card. */
  private tile = 48;
  private warm = false;
  private empty: WebGLVertexArrayObject;

  constructor() {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    if (!gl) throw new Error('This browser cannot show 3D graphics.');
    this.gl = gl;
    this.precise = Boolean(gl.getExtension('EXT_color_buffer_float'));
    if (!this.precise && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('This graphics card cannot run the renderer.');
    this.textureSize = matchMedia('(pointer: coarse)').matches ? 1024 : 2048;
    this.trace = new Program(gl, TRACE);
    this.prepare = new Program(gl, PREPARE);
    this.smooth = new Program(gl, SMOOTH);
    this.develop = new Program(gl, DEVELOP);
    this.painter = new Painter(gl);
    this.empty = gl.createVertexArray();
    gl.bindVertexArray(this.empty);
  }

  /** Resolves once the graphics card has the programs ready, which takes a few seconds the first time. */
  async ready() {
    for (const program of [this.trace, this.prepare, this.smooth, this.develop]) await program.ready();
  }

  get lost() {
    return this.gl.isContextLost();
  }

  dispose() {
    this.stop();
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    this.canvas.remove();
  }

  // --- What is in the picture ---------------------------------------------------

  setModel(solid: Solid) {
    const most = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
    if (rows((solid.positions.length / 9) * 3) > most - 256) throw new Error('This model has too many triangles for this graphics card to render.');
    this.modelPack = pack(solid);
  }

  async setScene(builder: Builder, model: Material & { clear?: number; absorb?: [number, number, number] }, lighting: Lighting) {
    const { gl } = this;
    this.lighting = lighting;

    // Geometry: the model first, then the scene right behind it.
    const positions = new Float32Array(builder.positions);
    const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
    const bvh = new MeshBVH(geometry, { indirect: true });
    const scene = pack({ positions, normals: new Float32Array(builder.normals), bvh, inverted: false });
    const body = this.modelPack!;
    this.sceneNode = (body.nodeRows * ROW) / 2;
    // Triangles take three pixels each, so the scene starts at the next row that is also a multiple of three.
    const gap = (3 - (body.triangleRows % 3)) % 3;
    this.sceneTriangle = ((body.triangleRows + gap) * ROW) / 3;
    this.textures.nodes = this.store(this.textures.nodes, [[0, body.nodeRows, body.nodes], [body.nodeRows, scene.nodeRows, scene.nodes]]);
    this.textures.triangles = this.store(this.textures.triangles, [[0, body.triangleRows, body.triangles], [body.triangleRows + gap, scene.triangleRows, scene.triangles]]);

    const corners = new Float32Array(scene.triangleRows * ROW * 4);
    for (let t = 0; t < scene.count; t++) {
      const from = scene.order ? scene.order[t] : t;
      for (let c = 0; c < 3; c++) {
        corners[(t * 3 + c) * 4] = builder.uvs[from * 6 + c * 2];
        corners[(t * 3 + c) * 4 + 1] = builder.uvs[from * 6 + c * 2 + 1];
        corners[(t * 3 + c) * 4 + 2] = builder.ids[from];
      }
    }
    this.textures.corners = this.picture(this.textures.corners, ROW, scene.triangleRows, gl.RGBA32F, gl.RGBA, gl.FLOAT, corners);

    // Materials, the model's own last.
    const list: (Material & { clear?: number; absorb?: [number, number, number] })[] = [...builder.materials, model];
    this.modelMaterial = list.length - 1;
    const paints: { name: TextureName; tile: number }[] = [];
    for (const m of list) if (m.texture && !paints.some((p) => p.name === m.texture)) paints.push({ name: m.texture, tile: m.tile ?? 400 });
    const table = new Float32Array(list.length * MATERIAL_TEXELS * 4);
    list.forEach((m, i) => {
      const color = typeof m.color === 'string' ? new Color(m.color).toArray() : m.color;
      const layer = m.texture ? paints.findIndex((p) => p.name === m.texture) * 2 : -1;
      table.set([
        ...color, m.roughness,
        m.metal ?? 0, m.coat ?? 0, m.coatRoughness ?? 0.08, m.leaf ?? 0,
        m.clear ?? 0, layer, m.tile ?? 400, m.bump ?? 1,
        ...(m.absorb ?? [0, 0, 0]), m.glow ? 1 : 0,
        ...(m.glow ?? [0, 0, 0]), m.ridge ?? 0,
      ], i * MATERIAL_TEXELS * 4);
    });
    this.textures.materials = this.picture(this.textures.materials, MATERIAL_TEXELS, list.length, gl.RGBA32F, gl.RGBA, gl.FLOAT, table);

    const { environment: e } = lighting;
    this.textures.environment = this.picture(this.textures.environment, e.width, e.height, gl.RGBA16F, gl.RGBA, gl.FLOAT, e.pixels, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    this.textures.picks = this.picture(this.textures.picks, PICKS, PICKS, gl.RG32F, gl.RG, gl.FLOAT, e.picks);

    const wanted = JSON.stringify(paints);
    if (wanted !== this.painted || !this.textures.paint) {
      if (this.textures.paint) gl.deleteTexture(this.textures.paint);
      this.textures.paint = null;
      this.textures.paint = await this.painter.paint(paints, this.textureSize);
      this.painted = wanted;
    }
  }

  private picture(old: WebGLTexture | null, width: number, height: number, inner: number, format: number, type: number, data: ArrayBufferView | null, filter?: number) {
    const { gl } = this;
    if (old) gl.deleteTexture(old);
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, inner, width, height);
    if (data) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, format, type, data);
    for (const which of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, which, filter ?? gl.NEAREST);
    for (const which of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, which, gl.CLAMP_TO_EDGE);
    return texture;
  }

  private store(old: WebGLTexture | null, parts: [number, number, Uint32Array][]) {
    const { gl } = this;
    const last = parts[parts.length - 1];
    const texture = this.picture(old, ROW, last[0] + last[1], gl.RGBA32UI, gl.RGBA_INTEGER, gl.UNSIGNED_INT, null);
    for (const [row, count, data] of parts) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row, ROW, count, gl.RGBA_INTEGER, gl.UNSIGNED_INT, data);
    return texture;
  }

  // --- Drawing --------------------------------------------------------------------

  private makeTargets(width: number, height: number): Targets {
    const { gl } = this;
    const kind = this.precise ? gl.RGBA32F : gl.RGBA16F;
    const one = (inner: number) => this.picture(null, width, height, inner, gl.RGBA, inner === gl.RGBA32F ? gl.FLOAT : gl.HALF_FLOAT, null, inner === gl.RGBA16F ? gl.LINEAR : gl.NEAREST);
    const sheet = (inner: number): Sheet => {
      const texture = one(inner), frame = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, frame };
    };
    const light = [sheet(kind), sheet(kind)];
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      this.dropTargets({ width, height, parts: [light], smooth: [] });
      if (!this.precise) throw new Error('This graphics card cannot run the renderer.');
      this.precise = false;
      return this.makeTargets(width, height);
    }
    const pair = () => [sheet(gl.RGBA16F), sheet(gl.RGBA16F)];
    return { width, height, parts: [light, pair(), pair()], smooth: pair() };
  }

  private dropTargets(t: Targets | null) {
    const { gl } = this;
    for (const s of t ? [...t.parts.flat(), ...t.smooth] : []) {
      gl.deleteTexture(s.texture);
      gl.deleteFramebuffer(s.frame);
    }
  }

  stop() {
    this.run++;
  }

  /**
   * Draws `samples` rounds of a picture of the given size. The canvas shows the result so far
   * whenever `onProgress` is called. Resolves to false when it was stopped or replaced.
   */
  async render(view: View, width: number, height: number, samples: number, { steps = 16, seed = 1, onProgress }: {
    steps?: number;
    seed?: number;
    onProgress?: (done: number) => void;
  } = {}): Promise<boolean> {
    const run = ++this.run;
    if (this.targets?.width !== width || this.targets.height !== height) {
      this.dropTargets(this.targets);
      this.targets = null;
      this.targets = this.makeTargets(width, height);
    }
    const t = this.targets;
    let shownAt = performance.now(), pause = 60;
    for (let sample = 0; sample < samples; sample++) {
      for (let y = 0; y < height; ) {
        const rows = Math.min(this.tile, height - y);
        this.drawTile(view, t, sample, seed, steps, y, rows);
        const took = await this.finished();
        if (run !== this.run) return false;
        if (this.lost) throw new Error('The graphics card gave up on this picture. Try a smaller size.');
        // The very first tile also pays for the driver's own preparations, so it says nothing about speed.
        if (this.warm && rows === this.tile) this.tile = Math.max(2, Math.min(4096, Math.round(this.tile * Math.min(2.5, Math.max(0.3, IDEAL_TILE / Math.max(took, 1))))));
        this.warm = true;
        y += rows;
      }
      const now = performance.now(), done = sample + 1;
      if (done === samples || now - shownAt > pause) {
        this.show(t, done, view);
        onProgress?.(done);
        // Cleaning up costs about as much as a round, so it happens less and less often.
        pause = Math.min(700, pause * 1.35);
        shownAt = performance.now();
      }
    }
    return true;
  }

  /** Waits until the graphics card is through with what it was given; returns the milliseconds it took. */
  private finished(): Promise<number> {
    const { gl } = this;
    const began = performance.now();
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (!fence) return Promise.resolve(0);
    const { port1, port2 } = new MessageChannel();
    return new Promise((resolve) => {
      let tries = 0;
      const look = () => {
        const state = gl.clientWaitSync(fence, 0, 0);
        if (state === gl.TIMEOUT_EXPIRED && !gl.isContextLost()) {
          // Asking without a pause at first keeps quick cards busy; later it only burns power.
          if (tries++ < 20) port2.postMessage(0);
          else setTimeout(look, 4);
          return;
        }
        gl.deleteSync(fence);
        port1.close();
        resolve(performance.now() - began);
      };
      port1.onmessage = look;
      port2.postMessage(0);
    });
  }

  private bind(program: Program, unit: number, name: string, texture: WebGLTexture | null, kind?: number) {
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(kind ?? gl.TEXTURE_2D, texture);
    gl.uniform1i(program.at(name), unit);
  }

  private drawTile(view: View, t: Targets, sample: number, seed: number, steps: number, y: number, rows: number) {
    const { gl, trace: p, textures, lighting: light } = this;
    gl.useProgram(p.handle);
    gl.viewport(0, 0, t.width, t.height);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, y, t.width, rows);
    this.bind(p, 0, 'uNodes', textures.nodes);
    this.bind(p, 1, 'uTriangles', textures.triangles);
    this.bind(p, 2, 'uCorners', textures.corners);
    this.bind(p, 3, 'uMaterials', textures.materials);
    this.bind(p, 4, 'uEnvironment', textures.environment);
    this.bind(p, 5, 'uEnvironmentPicks', textures.picks);
    this.bind(p, 6, 'uTextures', textures.paint, gl.TEXTURE_2D_ARRAY);
    gl.uniform2f(p.at('uSize'), t.width, t.height);
    gl.uniform1ui(p.at('uSample'), sample);
    gl.uniform1ui(p.at('uSeed'), seed);
    gl.uniform1i(p.at('uSteps'), steps);
    gl.uniform1f(p.at('uTextureSize'), this.textureSize);
    gl.uniform3f(p.at('uEye'), view.eye.x, view.eye.y, view.eye.z);
    gl.uniform3f(p.at('uRight'), view.right.x, view.right.y, view.right.z);
    gl.uniform3f(p.at('uUp'), view.up.x, view.up.y, view.up.z);
    gl.uniform3f(p.at('uForward'), view.forward.x, view.forward.y, view.forward.z);
    gl.uniform4f(p.at('uFrame'), ...view.frame);
    gl.uniform1f(p.at('uLens'), view.lens);
    gl.uniform1f(p.at('uFocus'), view.focus);
    gl.uniformMatrix4fv(p.at('uToModel'), false, view.model.clone().invert().elements);
    gl.uniformMatrix3fv(p.at('uFromModel'), false, new Matrix3().getNormalMatrix(view.model).elements);
    gl.uniform1ui(p.at('uSceneNode'), this.sceneNode);
    gl.uniform1ui(p.at('uSceneTriangle'), this.sceneTriangle);
    gl.uniform1i(p.at('uModelMaterial'), this.modelMaterial);
    gl.uniform2f(p.at('uLayer'), ...view.layer);
    const c = Math.cos(view.yaw), s = Math.sin(view.yaw);
    gl.uniform4f(p.at('uYaw'), c, s, -s, c);

    const turn = (light.turn * Math.PI) / 180;
    gl.uniform2f(p.at('uEnvironmentTurn'), Math.cos(turn), Math.sin(turn));
    gl.uniform3f(p.at('uEnvironmentLight'), ...light.ambient);
    gl.uniform3f(p.at('uBackdrop'), ...light.backdrop);
    gl.uniform1f(p.at('uBackdropBlur'), light.backdropBlur);
    const sun = light.sun;
    const toSun = new Vector3(...(sun?.direction ?? [0, 0, 1])).normalize();
    gl.uniform3f(p.at('uSunDirection'), toSun.x, toSun.y, toSun.z);
    // Given as the light that arrives; the smaller the disc, the brighter it has to be.
    const disc = sun ? 1 - Math.cos((sun.size * Math.PI) / 180) : 1;
    const [sr, sg, sb] = sun?.light ?? [0, 0, 0];
    gl.uniform3f(p.at('uSunLight'), sr / (2 * Math.PI * disc), sg / (2 * Math.PI * disc), sb / (2 * Math.PI * disc));
    gl.uniform1f(p.at('uSunCos'), sun ? 1 - disc : 2);
    const lamps = light.lamps.slice(0, MAX_PANELS);
    gl.uniform1i(p.at('uPanels'), lamps.length);
    if (lamps.length) {
      for (const [name, key] of [['uPanelCorner', 'corner'], ['uPanelU', 'u'], ['uPanelV', 'v'], ['uPanelLight', 'light']] as const) {
        gl.uniform3fv(p.at(`${name}[0]`), lamps.flatMap((l) => l[key]));
      }
    }
    const shares = [0.4, sun ? 0.3 : 0, lamps.length ? 0.5 : 0], sum = shares[0] + shares[1] + shares[2];
    gl.uniform2f(p.at('uPick'), shares[0] / sum, shares[1] / sum);
    for (let part = 0; part < (sample < SHAPE_ROUNDS ? 3 : 1); part++) {
      const [from, to] = [t.parts[part][(sample + 1) % 2], t.parts[part][sample % 2]];
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
      this.bind(p, 7, 'uSoFar', from.texture);
      gl.uniform1i(p.at('uPart'), part);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.SCISSOR_TEST);
  }

  /** Cleans up what noise is left and puts the result on the canvas. */
  private show(t: Targets, samples: number, view: View) {
    const { gl, prepare, smooth, develop } = this;
    const last = (part: number, rounds: number) => t.parts[part][(Math.min(samples, rounds) - 1) % 2].texture;
    const color = last(0, Infinity), albedo = last(1, SHAPE_ROUNDS), normal = last(2, SHAPE_ROUNDS);
    gl.viewport(0, 0, t.width, t.height);
    gl.useProgram(prepare.handle);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.smooth[0].frame);
    this.bind(prepare, 0, 'uColor', color);
    this.bind(prepare, 1, 'uAlbedo', albedo);
    gl.uniform1f(prepare.at('uSamples'), samples);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.useProgram(smooth.handle);
    this.bind(smooth, 1, 'uAlbedo', albedo);
    this.bind(smooth, 2, 'uNormal', normal);
    const passes = samples < 64 ? 5 : samples < 400 ? 4 : 3;
    let at = 0;
    for (let i = 0; i < passes; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.smooth[1 - at].frame);
      this.bind(smooth, 0, 'uLight', t.smooth[at].texture);
      gl.uniform1i(smooth.at('uStride'), 1 << i);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      at = 1 - at;
    }

    if (this.canvas.width !== t.width || this.canvas.height !== t.height) {
      this.canvas.width = t.width;
      this.canvas.height = t.height;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, t.width, t.height);
    gl.useProgram(develop.handle);
    this.bind(develop, 0, 'uLight', t.smooth[at].texture);
    this.bind(develop, 1, 'uAlbedo', albedo);
    gl.uniform2f(develop.at('uSize'), t.width, t.height);
    gl.uniform4f(develop.at('uWindow'), ...(view.window ?? ([0, 0, 1, 1] as const)));
    const { exposure, contrast, saturation, vignette } = this.lighting;
    gl.uniform4f(develop.at('uGrade'), exposure, contrast, saturation, vignette);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
