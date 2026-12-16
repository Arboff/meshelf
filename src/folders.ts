import type { Folder } from '../shared/types.ts';

const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, undefined, { numeric: true });

export const childrenOf = (folders: Folder[], parent: string | null) => folders.filter((f) => f.parent === parent).sort(byName);

/** The folder and everything it is in, from the top down. */
export function trail(folders: Folder[], id: string | null): Folder[] {
  const found: Folder[] = [];
  for (let at = folders.find((f) => f.id === id); at && !found.includes(at); at = folders.find((f) => f.id === at!.parent)) found.unshift(at);
  return found;
}

export const pathOf = (folders: Folder[], id: string | null) =>
  trail(folders, id)
    .map((f) => f.name)
    .join(' / ');

/** The ids of a folder and of every folder below it. */
export function within(folders: Folder[], id: string): Set<string> {
  const found = new Set([id]);
  // A set also visits what is added to it on the way.
  for (const parent of found) for (const f of folders) if (f.parent === parent) found.add(f.id);
  return found;
}

/** Every folder in reading order: each one is followed by what is in it. */
export function tree(folders: Folder[], parent: string | null = null, depth = 0): { folder: Folder; depth: number }[] {
  if (depth > 50) return [];
  return childrenOf(folders, parent).flatMap((folder) => [{ folder, depth }, ...tree(folders, folder.id, depth + 1)]);
}

/** Where the library was last open, for the way back from a model. */
export const lastFolder: { url: string | null } = { url: null };
export const folderUrl = (id: string | null) => (id ? `/folder/${id}` : '/');
export const folderInUrl = (path: string) => /^\/folder\/([0-9a-f-]{36})$/.exec(path)?.[1] ?? null;
