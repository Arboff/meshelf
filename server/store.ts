import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { freemem } from 'node:os';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Worker } from 'node:worker_threads';
import { completePrint, DEFAULT_COLOR, DEFAULT_SETTINGS } from '../shared/defaults.ts';
import { ORIGINAL, scaleMeasurements } from '../shared/scale.ts';
import { StatsBuilder } from '../shared/stl.ts';
import type { Attachment, Folder, Model, ModelPatch, Settings, StlStats, Unit, Vec3 } from '../shared/types.ts';
import { tooLarge, UserError } from './errors.ts';
import { readTriangles } from './stl.ts';

const ID = /^[0-9a-f-]{36}$/;
/** Memory for preparing a model: so much for each triangle, and for running at all. */
const PACK_TRIANGLE = 115, PACK_BASE = 24 * 1024 * 1024;

/**
 * Everything lives in plain files: one folder per model holding the untouched STL,
 * a readable meta.json, the thumbnail, a compact copy for the viewer and any CAD source files. Copying the data
 * folder is a complete backup, and no database can get between you and your models.
 */
export class Store {
  private models = new Map<string, Model>();
  private queue = new Map<string, Promise<unknown>>();
  private root: string;
  private maxBytes: number;
  settings: Settings = DEFAULT_SETTINGS;
  folders: Folder[] = [];

  constructor(root: string, maxBytes: number) {
    this.root = root;
    this.maxBytes = maxBytes;
  }

  dir(id: string) {
    if (!ID.test(id)) throw new UserError(404, 'Model not found.');
    return path.join(this.root, 'models', id);
  }
  stlPath(id: string) {
    return path.join(this.dir(id), 'model.stl');
  }
  meshPath(id: string) {
    return path.join(this.dir(id), 'mesh');
  }
  thumbPath(id: string) {
    return path.join(this.dir(id), 'thumb');
  }
  attachmentPath(id: string, name: string) {
    return path.join(this.dir(id), 'source', safeFileName(name));
  }
  private get incoming() {
    return path.join(this.root, 'incoming');
  }

  async open() {
    await mkdir(path.join(this.root, 'models'), { recursive: true });
    await rm(this.incoming, { recursive: true, force: true });
    await mkdir(this.incoming, { recursive: true });
    try {
      this.folders = JSON.parse(await readFile(path.join(this.root, 'folders.json'), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('folders.json could not be read; every model is shown at the top.');
    }
    for (const entry of await readdir(path.join(this.root, 'models'), { withFileTypes: true })) {
      if (!entry.isDirectory() || !ID.test(entry.name)) continue;
      try {
        const model = JSON.parse(await readFile(path.join(this.dir(entry.name), 'meta.json'), 'utf8')) as Model;
        // Models saved by the first version have no folder or share yet.
        const folder = this.folders.some((f) => f.id === model.folder) ? model.folder : null;
        const print = model.print ? completePrint(model.print) : null;
        this.models.set(entry.name, { ...model, id: entry.name, folder, print, share: model.share ?? null, scale: model.scale ?? ORIGINAL });
      } catch (error) {
        console.warn(`Skipped ${entry.name}: its meta.json could not be read (${(error as Error).message}).`);
      }
    }
    try {
      const saved = JSON.parse(await readFile(path.join(this.root, 'settings.json'), 'utf8'));
      this.settings = mergeSettings(DEFAULT_SETTINGS, saved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('settings.json could not be read; using defaults.');
    }
  }

  /** The signing secret is created once and kept with the data so sign-ins survive restarts. */
  async secret(): Promise<Buffer> {
    const file = path.join(this.root, '.session-key');
    try {
      const key = Buffer.from((await readFile(file, 'utf8')).trim(), 'hex');
      if (key.length === 32) return key;
    } catch {}
    const key = randomBytes(32);
    await writeFile(file, key.toString('hex'), { mode: 0o600 });
    return key;
  }

  list(includePrivate: boolean): Model[] {
    return [...this.models.values()]
      .filter((m) => includePrivate || !m.private)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get privateCount() {
    return [...this.models.values()].filter((m) => m.private).length;
  }

  /** A locked private model answers exactly like one that does not exist. */
  get(id: string, includePrivate: boolean): Model {
    const model = this.models.get(id);
    if (!model || (model.private && !includePrivate)) throw new UserError(404, 'Model not found.');
    return model;
  }

  /** Trashed and private models stop answering to their link, as does a link that was withdrawn. */
  shared(token: string): Model {
    const model = [...this.models.values()].find((m) => m.share?.token === token);
    if (!model || model.deletedAt || model.private) throw new UserError(404, 'This link does not work any more.');
    return model;
  }

  share(id: string) {
    return this.change(id, (model) => {
      if (model.private) throw new UserError(409, 'Private models cannot be shared. Turn off Private first.');
      if (model.deletedAt) throw new UserError(409, 'Restore the model before sharing it.');
      return { ...model, share: model.share ?? { token: randomBytes(24).toString('base64url'), createdAt: new Date().toISOString() } };
    }, false);
  }

  unshare(id: string) {
    return this.change(id, (model) => ({ ...model, share: null }), false);
  }

  private folder(id: string): Folder {
    const folder = this.folders.find((f) => f.id === id);
    if (!folder) throw new UserError(404, 'That folder does not exist any more.');
    return folder;
  }

  /** Folder names from the top down, for example ["Machines", "Printer"]. */
  folderPath(id: string | null): string[] {
    const names: string[] = [];
    for (let at = this.folders.find((f) => f.id === id); at && names.length < 100; at = this.folders.find((f) => f.id === at!.parent)) {
      names.unshift(at.name);
    }
    return names;
  }

  private async saveFolders(next: Folder[]) {
    await writeAtomic(path.join(this.root, 'folders.json'), JSON.stringify(next, null, 2));
    this.folders = next;
  }

  private refuseTwin(name: string, parent: string | null, except?: string) {
    const twin = this.folders.some((f) => f.parent === parent && f.id !== except && f.name.toLowerCase() === name.toLowerCase());
    if (twin) throw new UserError(409, `There is already a folder called “${name}” here.`);
  }

  addFolder(name: string, parent: string | null): Promise<Folder> {
    return this.exclusive('folders', async () => {
      if (parent) this.folder(parent);
      if (this.folders.length >= 2000) throw new UserError(409, 'There are too many folders.');
      this.refuseTwin(name, parent);
      const folder: Folder = { id: randomUUID(), name, parent };
      await this.saveFolders([...this.folders, folder]);
      return folder;
    });
  }

  editFolder(id: string, patch: Partial<Omit<Folder, 'id'>>): Promise<Folder> {
    return this.exclusive('folders', async () => {
      const folder = { ...this.folder(id), ...patch };
      for (let at = folder.parent; at; at = this.folder(at).parent) {
        if (at === id) throw new UserError(409, 'A folder cannot be moved into itself.');
      }
      this.refuseTwin(folder.name, folder.parent, id);
      await this.saveFolders(this.folders.map((f) => (f.id === id ? folder : f)));
      return folder;
    });
  }

  /** Removes only the folder. Whatever was in it moves one level up, so deleting a folder never loses a model. */
  removeFolder(id: string): Promise<void> {
    return this.exclusive('folders', async () => {
      const { parent } = this.folder(id);
      for (const model of [...this.models.values()]) {
        if (model.folder === id) await this.change(model.id, (m) => ({ ...m, folder: parent }), false);
      }
      await this.saveFolders(this.folders.filter((f) => f.id !== id).map((f) => (f.parent === id ? { ...f, parent } : f)));
    });
  }

  async add(
    body: Readable,
    options: { fileName: string; units: Unit; private: boolean; folder: string | null; allowDuplicate: boolean; seesPrivate: boolean },
  ): Promise<Model> {
    if (options.folder) this.folder(options.folder);
    const temp = path.join(this.incoming, randomUUID());
    try {
      const { size, sha256 } = await this.receive(body, temp);
      const twin = this.list(options.seesPrivate).find((m) => m.sha256 === sha256);
      if (twin && !options.allowDuplicate) {
        throw new UserError(409, `This file is already saved as “${twin.name}”${twin.deletedAt ? ' (in the trash)' : ''}.`, {
          duplicateOf: twin.id,
        });
      }
      const stats = await analyzeStl(temp, size);
      const id = randomUUID();
      const now = new Date().toISOString();
      const fileName = safeFileName(options.fileName);
      const model: Model = {
        id,
        name: fileName.replace(/\.stl$/i, '').replace(/_+/g, ' ').trim() || 'Untitled model',
        fileName,
        size,
        sha256,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        private: options.private,
        // The folder may have been deleted while the file was on its way.
        folder: this.folders.some((f) => f.id === options.folder) ? options.folder : null,
        share: null,
        tags: [],
        notes: '',
        units: options.units,
        color: DEFAULT_COLOR,
        orientation: [0, 0, 0, 1],
        scale: ORIGINAL,
        stats,
        print: null,
        measurements: [],
        attachments: [],
        thumb: 0,
      };
      await mkdir(this.dir(id), { recursive: true });
      await rename(temp, this.stlPath(id));
      await this.save(model);
      // Ready by the time the model is opened; if this fails, opening it tries again.
      void this.mesh(model).catch(() => {});
      return model;
    } finally {
      await rm(temp, { force: true });
    }
  }

  private async receive(body: Readable, file: string) {
    const hash = createHash('sha256');
    let size = 0;
    const max = this.maxBytes;
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > max) return done(tooLarge(max));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(body, meter, createWriteStream(file, { flush: true }));
    return { size, sha256: hash.digest('hex') };
  }

  private packing: Promise<unknown> = Promise.resolve();
  private packs = new Map<string, Promise<string | null>>();

  /**
   * The compact copy of a model for the viewer, made once and kept. Null when there is not enough
   * memory to make it, and the browser has to read the STL itself.
   */
  mesh(model: Model): Promise<string | null> {
    const running = this.packs.get(model.id);
    if (running) return running;
    const to = this.meshPath(model.id);
    const work = (async () => {
      if (await exists(to)) return to;
      // One at a time: several large models at once could fill the memory.
      const turn = this.packing.catch(() => {}).then(async () => {
        if (PACK_BASE + model.stats.triangles * PACK_TRIANGLE > spareMemory()) return null;
        await pack(this.stlPath(model.id), to);
        return to;
      });
      this.packing = turn;
      return turn;
    })();
    this.packs.set(model.id, work);
    work.catch(() => {}).finally(() => this.packs.delete(model.id));
    return work;
  }

  /** Makes the copies that are missing, such as those of models saved before there were any. */
  async prepare() {
    for (const { id } of this.list(true)) {
      const model = this.models.get(id);
      if (model && !model.deletedAt) await this.mesh(model).catch((error: Error) => console.warn(`${model.name}: ${error.message}`));
    }
  }

  patch(id: string, patch: ModelPatch): Promise<Model> {
    if (patch.folder) this.folder(patch.folder);
    // Moving a model to another folder is not a change to the model itself.
    const touch = Object.keys(patch).some((key) => key !== 'folder');
    return this.change(id, async (model) => {
      const next = { ...model, ...patch, share: patch.private ? null : model.share };
      if (patch.scale && patch.scale.some((s, k) => s !== model.scale[k])) {
        const by = patch.scale.map((s, k) => s / model.scale[k]) as Vec3;
        next.stats = await analyzeStl(this.stlPath(id), model.size, patch.scale);
        next.measurements = scaleMeasurements(next.measurements, by);
      }
      return next;
    }, touch);
  }

  trash(id: string) {
    return this.change(id, (model) => ({ ...model, deletedAt: new Date().toISOString() }));
  }

  restore(id: string) {
    return this.change(id, (model) => ({ ...model, deletedAt: null }));
  }

  async destroy(id: string) {
    await this.exclusive(id, async () => {
      this.models.delete(id);
      await rm(this.dir(id), { recursive: true, force: true });
    });
  }

  async setThumb(id: string, image: Buffer) {
    return this.change(id, async (model) => {
      await writeAtomic(this.thumbPath(id), image);
      return { ...model, thumb: Date.now() };
    }, false);
  }

  async attach(id: string, fileName: string, body: Readable): Promise<Model> {
    const temp = path.join(this.incoming, randomUUID());
    try {
      const { size } = await this.receive(body, temp);
      return await this.change(id, async (model) => {
        const name = safeFileName(fileName);
        await mkdir(path.join(this.dir(id), 'source'), { recursive: true });
        await rename(temp, this.attachmentPath(id, name));
        const added: Attachment = { name, size, addedAt: new Date().toISOString() };
        return { ...model, attachments: [...model.attachments.filter((a) => a.name !== name), added] };
      });
    } finally {
      await rm(temp, { force: true });
    }
  }

  detach(id: string, name: string) {
    return this.change(id, async (model) => {
      await rm(this.attachmentPath(id, name), { force: true });
      return { ...model, attachments: model.attachments.filter((a) => a.name !== name) };
    });
  }

  async saveSettings(next: Settings) {
    await this.exclusive('settings', async () => {
      this.settings = mergeSettings(DEFAULT_SETTINGS, next);
      await writeAtomic(path.join(this.root, 'settings.json'), JSON.stringify(this.settings, null, 2));
    });
    return this.settings;
  }

  private change(id: string, edit: (model: Model) => Model | Promise<Model>, touch = true): Promise<Model> {
    return this.exclusive(id, async () => {
      const current = this.models.get(id);
      if (!current) throw new UserError(404, 'Model not found.');
      const next = await edit(current);
      if (touch) next.updatedAt = new Date().toISOString();
      await this.save(next);
      return next;
    });
  }

  private async save(model: Model) {
    await writeAtomic(path.join(this.dir(model.id), 'meta.json'), JSON.stringify(model, null, 2));
    this.models.set(model.id, model);
  }

  /** Runs edits to one model after another, so two quick changes never overwrite each other. */
  private exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queue.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
    this.queue.set(key, run);
    run.catch(() => {}).finally(() => {
      if (this.queue.get(key) === run) this.queue.delete(key);
    });
    return run;
  }
}

async function writeAtomic(file: string, data: string | Buffer) {
  const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, data, { flush: true });
  await rename(temp, file);
}

/** Keeps letters from any alphabet; drops paths, control characters and names Windows rejects. */
export function safeFileName(input: string): string {
  const base = input.split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').replace(/^\.+/, '').replace(/[. ]+$/, '').trim();
  if (clean.length <= 150) return clean || 'file';
  const ext = path.extname(clean).slice(0, 12);
  return clean.slice(0, 150 - ext.length) + ext;
}

/** What can still be used without the system ending the server, also when its container has a limit. */
function spareMemory() {
  const limit = process.constrainedMemory();
  return limit > 0 ? Math.min(freemem(), limit - process.memoryUsage.rss()) : freemem();
}

function pack(from: string, to: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pack.worker.ts', import.meta.url), { workerData: { from, to } });
    worker.once('error', reject);
    worker.once('exit', (code) => (code === 0 ? resolve() : reject(new Error('The model could not be prepared.'))));
  });
}

export async function analyzeStl(file: string, size: number, [sx, sy, sz]: Vec3 = ORIGINAL): Promise<StlStats> {
  const stats = new StatsBuilder();
  for await (const c of readTriangles(file, size)) {
    for (let i = 0; i < c.length; i += 9) {
      stats.add(
        c[i] * sx, c[i + 1] * sy, c[i + 2] * sz,
        c[i + 3] * sx, c[i + 4] * sy, c[i + 5] * sz,
        c[i + 6] * sx, c[i + 7] * sy, c[i + 8] * sz,
      );
    }
  }
  if (stats.triangles === 0) throw new UserError(415, 'This STL has no triangles in it, so there is nothing to show.');
  return stats.finish();
}

/** Writes a model at its saved size as a binary STL, a piece at a time so large files never fill the memory. */
export async function* scaledStl(file: string, model: Pick<Model, 'size' | 'scale' | 'stats'>): AsyncGenerator<Buffer> {
  const { scale, stats, size } = model;
  const head = Buffer.alloc(84);
  head.write(`Resized in Meshelf: ${scale.map((s) => `${+(s * 100).toFixed(2)}%`).join(' x ')}`.slice(0, 79), 'latin1');
  head.writeUInt32LE(stats.triangles, 80);
  yield head;
  for await (const corners of readTriangles(file, size)) {
    const out = Buffer.alloc((corners.length / 9) * 50);
    let at = 0;
    for (let i = 0; i < corners.length; i += 9) {
      const p = new Float32Array(9);
      let sum = 0;
      for (let k = 0; k < 9; k++) sum += p[k] = corners[i + k] * scale[k % 3];
      if (!Number.isFinite(sum)) continue;
      const ux = p[3] - p[0], uy = p[4] - p[1], uz = p[5] - p[2], vx = p[6] - p[0], vy = p[7] - p[1], vz = p[8] - p[2];
      const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
      const length = Math.hypot(...n) || 1;
      for (let k = 0; k < 3; k++) out.writeFloatLE(n[k] / length, at + k * 4);
      for (let k = 0; k < 9; k++) out.writeFloatLE(p[k], at + 12 + k * 4);
      at += 50;
    }
    yield out.subarray(0, at);
  }
}

/** Hands out triangle corners in batches, 9 numbers per triangle, from either kind of STL. */
function mergeSettings(base: Settings, saved: Partial<Settings>): Settings {
  return {
    ...base,
    ...saved,
    look: { ...base.look, ...saved.look },
    print: completePrint(saved.print),
  };
}

export async function exists(file: string) {
  return stat(file).then(() => true, () => false);
}
