import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DEFAULT_COLOR, DEFAULT_SETTINGS } from '../shared/defaults.ts';
import { sniffStl, StatsBuilder } from '../shared/stl.ts';
import type { Attachment, Folder, Model, ModelPatch, Settings, StlStats, Unit } from '../shared/types.ts';

export class UserError extends Error {
  status: number;
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export const tooLarge = (max: number) =>
  new UserError(413, `The file is larger than the ${Math.round(max / 1048576)} MB limit. Raise MAX_UPLOAD_MB in .env to allow it.`);

const ID = /^[0-9a-f-]{36}$/;

/**
 * Everything lives in plain files: one folder per model holding the untouched STL,
 * a readable meta.json, the thumbnail and any CAD source files. Copying the data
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
        this.models.set(entry.name, { ...model, id: entry.name, folder, share: model.share ?? null });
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
        stats,
        print: null,
        measurements: [],
        attachments: [],
        thumb: 0,
      };
      await mkdir(this.dir(id), { recursive: true });
      await rename(temp, this.stlPath(id));
      await this.save(model);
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

  patch(id: string, patch: ModelPatch): Promise<Model> {
    if (patch.folder) this.folder(patch.folder);
    // Moving a model to another folder is not a change to the model itself.
    const touch = Object.keys(patch).some((key) => key !== 'folder');
    return this.change(id, (model) => ({ ...model, ...patch, share: patch.private ? null : model.share }), touch);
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

export async function analyzeStl(file: string, size: number): Promise<StlStats> {
  const handle = await open(file, 'r');
  const stats = new StatsBuilder();
  try {
    const head = Buffer.alloc(1024);
    const { bytesRead } = await handle.read(head, 0, 1024, 0);
    const kind = sniffStl(head.subarray(0, bytesRead), size);
    if (!kind) throw new UserError(415, 'This is not a readable STL file. In AutoCAD, export with the STLOUT command.');
    if (kind === 'binary') {
      const count = head.readUInt32LE(80);
      const perChunk = 20_000;
      const chunk = Buffer.alloc(perChunk * 50);
      for (let done = 0; done < count; ) {
        const { bytesRead: got } = await handle.read(chunk, 0, Math.min(perChunk, count - done) * 50, 84 + done * 50);
        const whole = Math.floor(got / 50);
        if (whole === 0) break;
        const view = new DataView(chunk.buffer, chunk.byteOffset, got);
        for (let t = 0; t < whole; t++) {
          const at = t * 50 + 12;
          const f = (k: number) => view.getFloat32(at + k * 4, true);
          stats.add(f(0), f(1), f(2), f(3), f(4), f(5), f(6), f(7), f(8));
        }
        done += whole;
      }
    } else {
      const corner: number[] = [];
      const lines = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
      for await (const line of lines) {
        const match = /^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)/i.exec(line);
        if (!match) continue;
        corner.push(+match[1], +match[2], +match[3]);
        if (corner.length === 9) {
          stats.add(...(corner as [number, number, number, number, number, number, number, number, number]));
          corner.length = 0;
        }
      }
    }
  } finally {
    await handle.close();
  }
  if (stats.triangles === 0) throw new UserError(415, 'This STL has no triangles in it, so there is nothing to show.');
  return stats.finish();
}

function mergeSettings(base: Settings, saved: Partial<Settings>): Settings {
  return {
    ...base,
    ...saved,
    look: { ...base.look, ...saved.look },
    print: {
      ...base.print,
      ...saved.print,
      filament: { ...base.print.filament, ...saved.print?.filament },
      resin: { ...base.print.resin, ...saved.print?.resin },
    },
  };
}

export async function exists(file: string) {
  return stat(file).then(() => true, () => false);
}
