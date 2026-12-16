import { chown, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app.ts';
import { Auth } from './auth.ts';
import { Store } from './store.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR ?? path.join(here, '..', 'data'));
const port = Number(process.env.PORT ?? 3865);
const maxBytes = Number(process.env.MAX_UPLOAD_MB || 512) * 1024 * 1024;
const proxies = Number(process.env.TRUST_PROXY || 0);

const stop = (message: string): never => {
  console.error(`\n  ${message}\n`);
  process.exit(1);
};

const sitePassword = process.env.SITE_PASSWORD ?? '';
const privatePassword = process.env.PRIVATE_PASSWORD ?? '';
if (!sitePassword) stop('SITE_PASSWORD is empty. Set it in the .env file, then start again.');
if (sitePassword === privatePassword) stop('SITE_PASSWORD and PRIVATE_PASSWORD are the same. Private models need their own password.');
if (!Number.isFinite(maxBytes) || maxBytes <= 0) stop('MAX_UPLOAD_MB must be a number of megabytes, for example 512.');
if (!Number.isInteger(proxies) || proxies < 0) stop('TRUST_PROXY must be the number of proxies in front of the site: 0 for none, 1 for one.');

const publicUrl = readPublicUrl(process.env.PUBLIC_URL?.trim() ?? '');

await mkdir(dataDir, { recursive: true });
await dropRoot(dataDir);

const store = new Store(dataDir, maxBytes);
try {
  await store.open();
} catch (error) {
  stop(`The data folder ${dataDir} cannot be used: ${(error as Error).message}`);
}
const auth = new Auth(await store.secret(), sitePassword, privatePassword);
if (!auth.privateEnabled && store.privateCount > 0) {
  console.warn(`${store.privateCount} private model(s) stay hidden until PRIVATE_PASSWORD is set in .env.`);
}

const app = buildApp({ store, auth, maxBytes, proxies, publicUrl, dist: path.join(here, '..', 'dist') });
await app.listen({ port, host: '0.0.0.0' });
console.log(`Meshelf is ready on http://localhost:${port} (${store.list(true).length} models)`);

void store.prepare();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    setTimeout(() => process.exit(0), 5000).unref();
    app.close().then(() => process.exit(0));
  });
}

/** Accepts "models.example.com" as well as a full address; links are built from what this returns. */
function readPublicUrl(value: string): string {
  if (!value) return '';
  const full = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  const url = URL.canParse(full) ? new URL(full) : null;
  if (!url || url.pathname !== '/' || url.search || url.hash || url.username) {
    return stop('PUBLIC_URL must be the address of the site, for example https://models.example.com.');
  }
  return url.origin;
}

/**
 * The container starts as root only long enough to take ownership of the mounted
 * data folder, then continues as the unprivileged "node" user.
 */
async function dropRoot(dir: string) {
  const uid = Number(process.env.RUN_AS_UID);
  if (!uid || process.getuid?.() !== 0) return;
  const own = async (target: string): Promise<void> => {
    const info = await stat(target);
    if (info.uid !== uid) await chown(target, uid, uid).catch(() => {});
    if (info.isDirectory()) for (const name of await readdir(target)) await own(path.join(target, name));
  };
  await own(dir);
  process.setgroups!([uid]);
  process.setgid!(uid);
  process.setuid!(uid);
}
