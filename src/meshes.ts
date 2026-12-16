import { api } from './api.ts';

export interface MeshAddress {
  /** The compact copy, and the STL itself for models that have none. */
  mesh: string;
  file: string;
}
export interface MeshFile {
  buffer: ArrayBuffer;
  packed: boolean;
}

interface Job {
  promise: Promise<MeshFile>;
  share: number;
  listeners: Set<(share: number) => void>;
}

const early = new Map<string, Job>();

function start({ mesh, file }: MeshAddress): Job {
  const listeners = new Set<(share: number) => void>();
  const job: Job = { share: 0, listeners, promise: undefined! };
  const tell = (share: number) => {
    job.share = share;
    for (const listener of listeners) listener(share);
  };
  job.promise = api.download(mesh, tell).then(async (buffer) =>
    buffer ? { buffer, packed: true } : { buffer: (await api.download(file, tell))!, packed: false },
  );
  job.promise.catch(() => early.delete(mesh));
  return job;
}

/** Starts fetching a model that is about to be opened, so that it is there when the page is. */
export function prefetchMesh(address: MeshAddress) {
  if (early.has(address.mesh)) return;
  // Only the last few: someone moving across a full library is not going to open everything.
  if (early.size >= 3) early.delete(early.keys().next().value!);
  early.set(address.mesh, start(address));
}

export async function fetchMesh(address: MeshAddress, onProgress: (share: number) => void = () => {}): Promise<MeshFile> {
  const job = early.get(address.mesh) ?? start(address);
  early.delete(address.mesh);
  onProgress(job.share);
  job.listeners.add(onProgress);
  return job.promise;
}
