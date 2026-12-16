import type { Folder, Model, ModelPatch, Session, Settings, SharedModel, Unit } from '../shared/types.ts';
import { seeVersion } from './update.ts';

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

let onSignedOut = () => {};
export const whenSignedOut = (callback: () => void) => {
  onSignedOut = callback;
};

const OFFLINE = 'The server cannot be reached. Check that it is running and try again.';
const BROKEN = 'The connection broke off while the model was loading.';
/** Pauses before asking again; together long enough for the server to restart. */
const RETRIES = [300, 1000, 2500, 5000];
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(method: string, url: string, body?: unknown, cache?: RequestCache): Promise<Response> {
  let response: Response;
  const raw = body instanceof Blob;
  try {
    response = await fetch(url, {
      method,
      cache,
      headers: body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' },
      body: body === undefined ? undefined : raw ? await body.arrayBuffer() : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, OFFLINE);
  }
  seeVersion(response.headers.get('X-Meshelf-Version'));
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && url !== '/api/login' && url !== '/api/private/unlock') onSignedOut();
    throw new ApiError(response.status, data.error ?? `The server answered with an error (${response.status}).`, data);
  }
  return response;
}
const json = async <T>(method: string, url: string, body?: unknown) => (await request(method, url, body)).json() as Promise<T>;
const model = (id: string) => `/api/models/${id}`;
const shared = (token: string) => `/api/shared/${token}`;

/** Reads a whole file, or null if the server has none to give. */
async function receive(url: string, fresh: boolean, onProgress: (share: number) => void): Promise<ArrayBuffer | null> {
  const response = await request('GET', url, undefined, fresh ? 'reload' : undefined);
  if (response.status === 204) return null;
  // Compressed files arrive unpacked, so their announced length is not the one to count to.
  const size = Number(response.headers.get('X-Full-Size') ?? response.headers.get('Content-Length'));
  let out = new Uint8Array(size || 1 << 20);
  let at = 0;
  try {
    const reader = response.body!.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (at + value.length > out.length) {
        const larger = new Uint8Array(Math.max(out.length * 2, at + value.length));
        larger.set(out);
        out = larger;
      }
      out.set(value, at);
      at += value.length;
      if (size) onProgress(Math.min(1, at / size));
    }
  } catch {
    throw new ApiError(0, BROKEN);
  }
  if (size && at !== size) throw new ApiError(0, BROKEN);
  return at === out.length ? out.buffer : out.slice(0, at).buffer;
}

export const api = {
  session: (active: boolean) => json<Session>('GET', `/api/session${active ? '?active=1' : ''}`),
  login: (password: string) => json<Session>('POST', '/api/login', { password }),
  logout: () => json<Session>('POST', '/api/logout', {}),
  unlock: (password: string) => json<Session>('POST', '/api/private/unlock', { password }),
  lock: () => json<Session>('POST', '/api/private/lock', {}),
  settings: () => json<Settings>('GET', '/api/settings'),
  saveSettings: (settings: Settings) => json<Settings>('PUT', '/api/settings', settings),
  models: () => json<Model[]>('GET', '/api/models'),
  patch: (id: string, patch: ModelPatch) => json<Model>('PATCH', model(id), patch),
  trash: (id: string) => json<Model>('DELETE', model(id)),
  restore: (id: string) => json<Model>('POST', `${model(id)}/restore`, {}),
  destroy: async (id: string) => void (await request('DELETE', `${model(id)}?forever=1`)),
  saveThumb: (id: string, image: Blob) => json<Model>('PUT', `${model(id)}/thumb`, image),
  detach: (id: string, name: string) => json<Model>('DELETE', `${model(id)}/source/${encodeURIComponent(name)}`),

  share: (id: string) => json<Model>('POST', `${model(id)}/share`, {}),
  unshare: (id: string) => json<Model>('DELETE', `${model(id)}/share`),
  shared: (token: string) => json<SharedModel>('GET', shared(token)),

  folders: () => json<Folder[]>('GET', '/api/folders'),
  addFolder: (name: string, parent: string | null) => json<Folder>('POST', '/api/folders', { name, parent }),
  editFolder: (id: string, patch: Partial<Omit<Folder, 'id'>>) => json<Folder>('PATCH', `/api/folders/${id}`, patch),
  removeFolder: async (id: string) => void (await request('DELETE', `/api/folders/${id}`)),

  fileUrl: (id: string) => `${model(id)}/file`,
  resizedUrl: (id: string) => `${model(id)}/file?size=saved`,
  sharedFileUrl: (token: string) => `${shared(token)}/file`,
  mesh: (m: Pick<Model, 'id' | 'sha256'>) => ({ mesh: `${model(m.id)}/mesh?v=${m.sha256.slice(0, 16)}`, file: `${model(m.id)}/file` }),
  sharedMesh: (token: string, sha256: string) => ({ mesh: `${shared(token)}/mesh?v=${sha256.slice(0, 16)}`, file: `${shared(token)}/file` }),
  sourceUrl: (id: string, name: string) => `${model(id)}/source/${encodeURIComponent(name)}`,
  thumbUrl: (m: Model) => `${model(m.id)}/thumb?v=${m.thumb}`,

  /** Keeps trying for a few seconds when the connection drops, the server restarts or a saved copy is damaged. */
  async download(url: string, onProgress: (share: number) => void): Promise<ArrayBuffer | null> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await receive(url, attempt > 0, onProgress);
      } catch (error) {
        const final = error instanceof ApiError && error.status >= 400 && error.status < 500;
        if (final || attempt === RETRIES.length) throw error;
        await pause(RETRIES[attempt]);
      }
    }
  },

  uploadModel(
    file: File,
    options: { units: Unit; private: boolean; folder: string | null; duplicate?: boolean },
    onProgress: (share: number) => void,
  ): Promise<Model> {
    const query = new URLSearchParams({ filename: file.name, units: options.units });
    if (options.private) query.set('private', '1');
    if (options.folder) query.set('folder', options.folder);
    if (options.duplicate) query.set('duplicate', '1');
    return send(`/api/models?${query}`, file, onProgress);
  },
  uploadSource: (id: string, file: File, onProgress: (share: number) => void = () => {}) =>
    send(`${model(id)}/source?${new URLSearchParams({ filename: file.name })}`, file, onProgress),
};

/** fetch cannot report upload progress, so files go through XMLHttpRequest. */
function send(url: string, file: File, onProgress: (share: number) => void): Promise<Model> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (event) => event.lengthComputable && onProgress(event.loaded / event.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response as Model);
      if (xhr.status === 401) onSignedOut();
      reject(new ApiError(xhr.status, xhr.response?.error ?? `The server answered with an error (${xhr.status}).`, xhr.response ?? {}));
    };
    xhr.onerror = () => reject(new ApiError(0, OFFLINE));
    xhr.send(file);
  });
}
