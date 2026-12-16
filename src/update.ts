/**
 * After an update of the app, the files that a tab left open still asks for are gone. The server
 * names its version in every answer, so such a tab can tell and starts afresh by itself.
 */
let known = '';
let outdated = false;

export function seeVersion(version: string | null) {
  if (!version) return;
  if (!known) known = version;
  else if (version !== known) outdated = true;
}
export const isOutdated = () => outdated;

/** Reloads the page if it belongs to an earlier version. Resolves to false when that is not the reason. */
async function refreshIfOutdated(): Promise<boolean> {
  const answer = await fetch('/api/health', { cache: 'no-store' }).catch(() => null);
  seeVersion(answer?.headers.get('X-Meshelf-Version') ?? null);
  if (outdated) location.reload();
  return outdated;
}

/** Loads a part of the app that is fetched only when needed. */
export async function part<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (error) {
    // The page is about to reload, so nothing after this matters.
    if (await refreshIfOutdated()) return new Promise<never>(() => {});
    throw error;
  }
}
