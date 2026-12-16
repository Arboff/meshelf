import { useSyncExternalStore } from 'react';
import { DEFAULT_SETTINGS } from '../shared/defaults.ts';
import type { Model, ModelPatch, Session, Settings, Unit } from '../shared/types.ts';
import { api, ApiError, whenSignedOut } from './api.ts';
import { queueThumb } from './thumbs.ts';

export interface Upload {
  key: number;
  file: File;
  sources: File[];
  status: 'waiting' | 'sending' | 'saved' | 'duplicate' | 'failed';
  progress: number;
  message?: string;
  modelId?: string;
}

export interface UploadOptions {
  units: Unit;
  private: boolean;
  tags: string[];
}

interface State {
  session: Session | null;
  models: Model[] | null;
  settings: Settings;
  uploads: Upload[];
  toast: { text: string; action?: { label: string; run: () => void } } | null;
  bootError: string | null;
}

let state: State = { session: null, models: null, settings: DEFAULT_SETTINGS, uploads: [], toast: null, bootError: null };
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}
export const getState = () => state;
export const useApp = <T>(select: (s: State) => T): T =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => select(state),
  );

// --- Messages ------------------------------------------------------------------

let toastTimer = 0;
export function toast(text: string, action?: { label: string; run: () => void }) {
  clearTimeout(toastTimer);
  set({ toast: { text, action } });
  toastTimer = window.setTimeout(() => set({ toast: null }), action ? 7000 : 4000);
}
export const hideToast = () => set({ toast: null });
export const complain = (error: unknown) => toast(error instanceof Error ? error.message : String(error));

// --- Signing in ------------------------------------------------------------------

async function enter(session: Session) {
  set({ session, bootError: null });
  if (!session.signedIn) return;
  const [settings, models] = await Promise.all([api.settings(), api.models()]);
  set({ settings, models });
  for (const model of models) if (!model.thumb && !model.deletedAt) queueThumb(model);
}

export async function boot() {
  try {
    await enter(await api.session(true));
  } catch (error) {
    set({ bootError: (error as Error).message });
  }
}

export const login = async (password: string) => enter(await api.login(password));

const signedOut = () =>
  set({ session: { signedIn: false, privateEnabled: false, privateUnlocked: false, maxUpload: 0 }, models: null, uploads: [] });
whenSignedOut(signedOut);

export async function logout() {
  await api.logout();
  signedOut();
}

export const unlock = async (password: string) => enter(await api.unlock(password));

export async function lock() {
  const session = await api.lock();
  hidePrivate(session);
}

function hidePrivate(session: Session) {
  set({ session, models: state.models?.filter((m) => !m.private) ?? null });
}

/** Private models lock themselves after an hour without use; this notices when that happens. */
export function watchSession() {
  let active = false;
  const mark = () => {
    active = true;
  };
  const check = async () => {
    if (!state.session?.signedIn || document.hidden) return;
    const was = active;
    active = false;
    try {
      const session = await api.session(was);
      if (!session.signedIn) signedOut();
      else if (state.session?.privateUnlocked && !session.privateUnlocked) {
        hidePrivate(session);
        toast('Private models are locked again.');
      }
    } catch {
      // Offline for a moment; the next check will tell.
    }
  };
  for (const name of ['pointerdown', 'keydown', 'wheel']) addEventListener(name, mark, { passive: true });
  document.addEventListener('visibilitychange', check);
  const timer = setInterval(check, 120_000);
  return () => {
    for (const name of ['pointerdown', 'keydown', 'wheel']) removeEventListener(name, mark);
    document.removeEventListener('visibilitychange', check);
    clearInterval(timer);
  };
}

// --- Models --------------------------------------------------------------------

export function putModel(model: Model) {
  const models = state.models ?? [];
  const known = models.some((m) => m.id === model.id);
  set({ models: known ? models.map((m) => (m.id === model.id ? model : m)) : [model, ...models] });
}

const pending = new Map<string, number>();

/** Shows the change at once and puts the old value back if the server refuses it. */
export async function patchModel(id: string, patch: ModelPatch) {
  const before = state.models?.find((m) => m.id === id);
  if (!before) return;
  putModel({ ...before, ...patch });
  pending.set(id, (pending.get(id) ?? 0) + 1);
  const settle = () => {
    const left = pending.get(id)! - 1;
    if (left) pending.set(id, left);
    else pending.delete(id);
    return left === 0;
  };
  try {
    const saved = await api.patch(id, patch);
    // While newer changes are on their way, this answer is already out of date.
    if (settle()) {
      const now = state.models?.find((m) => m.id === id);
      if (now) putModel({ ...saved, thumb: Math.max(saved.thumb, now.thumb) });
    }
  } catch (error) {
    settle();
    const undo = Object.fromEntries(Object.keys(patch).map((key) => [key, before[key as keyof Model]]));
    const now = state.models?.find((m) => m.id === id);
    if (now) putModel({ ...now, ...undo });
    complain(error);
  }
}

export async function trashModel(model: Model) {
  try {
    putModel(await api.trash(model.id));
    toast(`“${model.name}” moved to the trash.`, { label: 'Undo', run: () => void restoreModel(model) });
  } catch (error) {
    complain(error);
  }
}

export async function restoreModel(model: Model) {
  try {
    putModel(await api.restore(model.id));
    toast(`“${model.name}” restored.`);
  } catch (error) {
    complain(error);
  }
}

export async function destroyModels(models: Model[]) {
  for (const model of models) {
    await api.destroy(model.id);
    set({ models: state.models?.filter((m) => m.id !== model.id) ?? null });
  }
}

// --- Settings --------------------------------------------------------------------

let settingsTimer = 0;
export function changeSettings(change: (s: Settings) => Settings) {
  set({ settings: change(state.settings) });
  clearTimeout(settingsTimer);
  settingsTimer = window.setTimeout(() => api.saveSettings(state.settings).catch(complain), 500);
}

// --- Uploading -------------------------------------------------------------------

const baseName = (name: string) => name.replace(/\.[^.]+$/, '').toLowerCase();
const isStl = (file: File) => /\.stl$/i.test(file.name);
let nextKey = 1;

/** Pairs drawings with the STL of the same name; returns files that have nothing to go with. */
export function addFiles(files: File[]): File[] {
  const stls = files.filter(isStl);
  const others = files.filter((f) => !isStl(f));
  const waiting = state.uploads.filter((u) => u.status === 'waiting').map((u) => ({ ...u, sources: [...u.sources] }));
  const fresh: Upload[] = stls.map((file) => ({ key: nextKey++, file, sources: [], status: 'waiting', progress: 0 }));
  const loose: File[] = [];
  for (const file of others) {
    const home = [...fresh, ...waiting].find((u) => baseName(u.file.name) === baseName(file.name));
    if (home) home.sources.push(file);
    else loose.push(file);
  }
  const updated = new Map(waiting.map((u) => [u.key, u]));
  set({ uploads: [...state.uploads.map((u) => updated.get(u.key) ?? u), ...fresh] });
  return loose;
}

export const removeUpload = (key: number) => set({ uploads: state.uploads.filter((u) => u.key !== key) });
export const clearUploads = () => set({ uploads: state.uploads.filter((u) => u.status === 'sending') });

const editUpload = (key: number, patch: Partial<Upload>) =>
  set({ uploads: state.uploads.map((u) => (u.key === key ? { ...u, ...patch } : u)) });

export async function sendUpload(key: number, options: UploadOptions, duplicate = false) {
  const upload = state.uploads.find((u) => u.key === key);
  if (!upload) return;
  const limit = state.session?.maxUpload ?? Infinity;
  if (upload.file.size > limit) {
    return editUpload(key, { status: 'failed', message: `Larger than the ${Math.round(limit / 1048576)} MB limit set in .env.` });
  }
  editUpload(key, { status: 'sending', progress: 0, message: undefined });
  try {
    let model = await api.uploadModel(upload.file, { ...options, duplicate }, (progress) => editUpload(key, { progress }));
    // The model is safe from here on; a problem below must not look like a failed upload.
    const trouble: string[] = [];
    if (options.tags.length) model = await api.patch(model.id, { tags: options.tags }).catch(() => (trouble.push('the tags'), model));
    for (const source of upload.sources) {
      model = await api.uploadSource(model.id, source).catch(() => (trouble.push(source.name), model));
    }
    putModel(model);
    queueThumb(model, upload.file);
    editUpload(key, {
      status: 'saved',
      progress: 1,
      modelId: model.id,
      message: trouble.length ? `Saved, but not ${trouble.join(' or ')}. Add it from the model’s details.` : undefined,
    });
  } catch (error) {
    const duplicateOf = error instanceof ApiError && error.status === 409 ? (error.data.duplicateOf as string) : undefined;
    editUpload(key, { status: duplicateOf ? 'duplicate' : 'failed', message: (error as Error).message, modelId: duplicateOf });
  }
}

export async function sendAll(options: UploadOptions) {
  for (const upload of state.uploads.filter((u) => u.status === 'waiting')) await sendUpload(upload.key, options);
}
