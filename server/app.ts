import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import yazl from 'yazl';
import { isOriginal, isUnturned } from '../shared/scale.ts';
import type { Model, SharedModel } from '../shared/types.ts';
import { Auth, SESSION_DAYS } from './auth.ts';
import { tooLarge, UserError } from './errors.ts';
import { adjustedStl, exists, Store } from './store.ts';
import * as validate from './validate.ts';

const COOKIE = 'meshelf_session';
const squeeze = promisify(gzip);

declare module 'fastify' {
  interface FastifyRequest {
    sid: string | null;
    /** True while this device has private models unlocked. */
    seesPrivate: boolean;
  }
}

export function buildApp(options: { store: Store; auth: Auth; maxBytes: number; dist: string; proxies?: number; publicUrl?: string }): FastifyInstance {
  const { store, auth, maxBytes, dist, proxies, publicUrl = '' } = options;
  // Behind a proxy every visitor seems to come from the proxy; this finds the real address for the sign-in limit.
  const app = Fastify({ bodyLimit: 2 * 1024 * 1024, requestTimeout: 0, trustProxy: proxies ? (_address, hop) => hop < proxies : false });

  const index = path.join(dist, 'index.html');
  const version = existsSync(index) ? createHash('sha256').update(readFileSync(index)).digest('hex').slice(0, 12) : '';

  app.register(cookie);
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
  app.decorateRequest('sid', null);
  app.decorateRequest('seesPrivate', false);

  const rules =
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; " +
    "connect-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': rules,
    });
    const url = request.url.split('?')[0];
    if (!url.startsWith('/api/')) return;

    // Changes with every update of the app, so a tab that was left open notices it is out of date.
    reply.headers({ 'Cache-Control': 'no-store', 'X-Meshelf-Version': version });
    // Another site, or another app on the same machine, must not be able to act with your cookie.
    const origin = request.headers['sec-fetch-site'];
    if (request.method !== 'GET' && origin && origin !== 'same-origin' && origin !== 'none') {
      throw new UserError(403, 'This request came from another site.');
    }
    request.sid = auth.verify(request.cookies[COOKIE]);
    const passive = url === '/api/session' && !request.url.includes('active=1');
    request.seesPrivate = request.sid !== null && auth.isUnlocked(request.sid, !passive);
    // A shared link is its own key: it opens one model, for reading only.
    const byLink = url.startsWith('/api/shared/') && request.method === 'GET';
    const open = url === '/api/login' || url === '/api/session' || url === '/api/health' || byLink;
    if (!open && !request.sid) throw new UserError(401, 'Sign in to continue.');
  });

  // Lists of many models are mostly repetition, so they travel compressed.
  app.addHook('onSend', async (request, reply, payload) => {
    if (typeof payload !== 'string' || payload.length < 1500 || reply.hasHeader('Content-Encoding')) return payload;
    if (!/\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''))) return payload;
    reply.headers({ 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    reply.removeHeader('Content-Length');
    return squeeze(payload, { level: 5 });
  });

  /** Once an answer has begun, a failing disk can only cut it short; at least say so in the log. */
  const readable = (file: string, start = 0) =>
    createReadStream(file, { start }).on('error', (error) => console.error(`${path.basename(file)} could not be read: ${error.message}`));

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    if (error instanceof UserError) return reply.code(error.status).send({ error: error.message, ...error.extra });
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ error: error.message });
    // The browser went away mid-upload; there is nobody left to answer.
    if ((error as NodeJS.ErrnoException).code === 'ERR_STREAM_PREMATURE_CLOSE' || request.raw.destroyed) {
      return reply.code(499).send({ error: 'The upload was interrupted.' });
    }
    console.error(error);
    const full = (error as NodeJS.ErrnoException).code === 'ENOSPC';
    return reply.code(500).send({ error: full ? 'The disk is full.' : 'Something went wrong on the server. Check its log.' });
  });

  const session = (request: FastifyRequest) => ({
    signedIn: request.sid !== null,
    privateEnabled: request.sid !== null && auth.privateEnabled,
    privateUnlocked: request.seesPrivate,
    maxUpload: maxBytes,
    publicUrl: request.sid === null ? '' : publicUrl,
  });

  const tryPassword = (request: FastifyRequest, reply: FastifyReply, accept: (password: string) => boolean) => {
    const wait = auth.retryAfter(request.ip);
    if (wait) {
      reply.header('Retry-After', wait);
      throw new UserError(429, `Too many wrong passwords. Try again in ${Math.ceil(wait / 60)} min.`);
    }
    const password = (request.body as { password?: unknown } | null)?.password;
    if (typeof password !== 'string' || !accept(password)) {
      auth.fail(request.ip);
      throw new UserError(401, 'That password is not right.');
    }
    auth.succeed(request.ip);
    return password;
  };

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/session', async (request) => session(request));

  app.post('/api/login', async (request, reply) => {
    const password = tryPassword(request, reply, (p) => auth.isSitePassword(p) || auth.isPrivatePassword(p));
    const { token, sid } = auth.issue();
    if (auth.isPrivatePassword(password)) auth.unlock(sid);
    request.sid = sid;
    request.seesPrivate = auth.isUnlocked(sid);
    const secure = request.protocol === 'https' || request.headers['x-forwarded-proto'] === 'https';
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: SESSION_DAYS * 86_400 });
    return session(request);
  });

  app.post('/api/logout', async (request, reply) => {
    auth.lock(request.sid!);
    reply.clearCookie(COOKIE, { path: '/' });
    request.sid = null;
    request.seesPrivate = false;
    return session(request);
  });

  app.post('/api/private/unlock', async (request, reply) => {
    if (!auth.privateEnabled) throw new UserError(400, 'Set PRIVATE_PASSWORD in .env to use private models.');
    tryPassword(request, reply, (p) => auth.isPrivatePassword(p));
    auth.unlock(request.sid!);
    request.seesPrivate = true;
    return session(request);
  });

  app.post('/api/private/lock', async (request) => {
    auth.lock(request.sid!);
    request.seesPrivate = false;
    return session(request);
  });

  app.get('/api/settings', async () => store.settings);
  app.put('/api/settings', async (request) => store.saveSettings(validate.settings(request.body)));

  app.get('/api/folders', async () => store.folders);
  app.post('/api/folders', async (request, reply) => {
    const body = validate.object(request.body);
    reply.code(201);
    return store.addFolder(validate.folderName(body.name), validate.folderId(body.parent));
  });
  app.patch<{ Params: { id: string } }>('/api/folders/:id', async (request) =>
    store.editFolder(request.params.id, validate.folderPatch(request.body)),
  );
  app.delete<{ Params: { id: string } }>('/api/folders/:id', async (request, reply) => {
    await store.removeFolder(request.params.id);
    return reply.code(204).send();
  });

  type Token = { Params: { token: string } };
  app.get<Token>('/api/shared/:token', async (request): Promise<SharedModel> => {
    const { name, fileName, size, sha256, units, color, orientation, scale, stats, measurements } = store.shared(request.params.token);
    const { look, displayUnit } = store.settings;
    return { model: { name, fileName, size, sha256, units, color, orientation, scale, stats, measurements }, look, displayUnit };
  });
  app.get<Token>('/api/shared/:token/file', async (request, reply) => {
    const model = store.shared(request.params.token);
    return asDrawn(model) ? sendStl(model, request, reply) : sendAdjusted(model, reply);
  });
  app.get<Token>('/api/shared/:token/mesh', async (request, reply) => sendMesh(store.shared(request.params.token), request, reply));

  app.get('/api/models', async (request) => store.list(request.seesPrivate));

  type Id = { Params: { id: string } };
  const find = (request: FastifyRequest): Model => store.get((request.params as { id: string }).id, request.seesPrivate);
  const requirePrivate = (request: FastifyRequest) => {
    if (!request.seesPrivate) throw new UserError(403, 'Unlock private models first.');
  };

  app.post('/api/models', async (request, reply) => {
    const query = request.query as Record<string, string | undefined>;
    const isPrivate = query.private === '1';
    if (isPrivate) requirePrivate(request);
    const model = await store.add(streamOf(request, maxBytes), {
      fileName: query.filename || 'model.stl',
      units: validate.unit(query.units ?? 'mm'),
      private: isPrivate,
      folder: validate.folderId(query.folder),
      allowDuplicate: query.duplicate === '1',
      seesPrivate: request.seesPrivate,
    });
    reply.code(201);
    return model;
  });

  app.get<Id>('/api/models/:id', async (request) => find(request));

  app.patch<Id>('/api/models/:id', async (request) => {
    const model = find(request);
    const patch = validate.modelPatch(request.body);
    if (patch.private) requirePrivate(request);
    return store.patch(model.id, patch);
  });

  app.delete<Id>('/api/models/:id', async (request, reply) => {
    const model = find(request);
    if ((request.query as { forever?: string }).forever !== '1') return store.trash(model.id);
    if (!model.deletedAt) throw new UserError(409, 'Move the model to the trash before deleting it for good.');
    await store.destroy(model.id);
    return reply.code(204).send();
  });

  app.post<Id>('/api/models/:id/restore', async (request) => store.restore(find(request).id));

  app.post<Id>('/api/models/:id/share', async (request) => store.share(find(request).id));
  app.delete<Id>('/api/models/:id/share', async (request) => store.unshare(find(request).id));

  const sendStl = (model: Model, request: FastifyRequest, reply: FastifyReply) => {
    const etag = `"${model.sha256}"`;
    reply.headers({ ETag: etag, 'Cache-Control': model.private ? 'no-store' : 'private, no-cache' });
    if (!model.private && request.headers['if-none-match'] === etag) return reply.code(304).send();
    reply.headers({ 'Content-Type': 'model/stl', 'Content-Length': model.size, 'Content-Disposition': attachment(model.fileName) });
    return reply.send(readable(store.stlPath(model.id)));
  };
  /** The model at its saved size; the uploaded file stays as it is. */
  const asDrawn = (model: Model) => isOriginal(model.scale) && isUnturned(model.orientation);
  const sendAdjusted = (model: Model, reply: FastifyReply) => {
    const name = `${model.fileName.replace(/\.stl$/i, '')} (${isOriginal(model.scale) ? 'rotated' : 'resized'}).stl`;
    reply.headers({ 'Content-Type': 'model/stl', 'Content-Length': 84 + model.stats.triangles * 50, 'Content-Disposition': attachment(name) });
    return reply.send(Readable.from(adjustedStl(store.stlPath(model.id), model), { objectMode: false }));
  };
  app.get<Id>('/api/models/:id/file', async (request, reply) => {
    const model = find(request);
    const adjusted = (request.query as { size?: string }).size === 'saved' && !asDrawn(model);
    return adjusted ? sendAdjusted(model, reply) : sendStl(model, request, reply);
  });

  /** The compact copy the viewer loads. Its address changes with the file, so browsers may keep it for good. */
  const sendMesh = async (model: Model, request: FastifyRequest, reply: FastifyReply) => {
    const file = await store.mesh(model, true);
    if (!file || !/\bgzip\b/.test(String(request.headers['accept-encoding'] ?? ''))) return reply.code(204).send();
    const handle = await open(file, 'r');
    const size = Buffer.alloc(4);
    let length: number;
    try {
      await handle.read(size, 0, 4, 0);
      length = (await handle.stat()).size - 4;
    } finally {
      await handle.close();
    }
    reply.headers({
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'gzip',
      'Content-Length': length,
      'X-Full-Size': size.readUInt32LE(),
      'Cache-Control': model.private ? 'no-store' : 'private, max-age=31536000, immutable',
    });
    return reply.send(readable(file, 4));
  };
  app.get<Id>('/api/models/:id/mesh', async (request, reply) => sendMesh(find(request), request, reply));

  app.get<Id>('/api/models/:id/thumb', async (request, reply) => {
    const model = find(request);
    if (!model.thumb || !(await exists(store.thumbPath(model.id)))) throw new UserError(404, 'No preview yet.');
    const image = await readFile(store.thumbPath(model.id));
    reply.headers({
      'Content-Type': imageType(image) ?? 'application/octet-stream',
      'Cache-Control': model.private ? 'no-store' : 'private, max-age=31536000, immutable',
    });
    return reply.send(image);
  });

  app.put<Id>('/api/models/:id/thumb', async (request) => {
    const model = find(request);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of streamOf(request, 4 * 1024 * 1024)) {
      size += chunk.length;
      if (size > 4 * 1024 * 1024) throw new UserError(413, 'The preview image is too large.');
      chunks.push(chunk);
    }
    const image = Buffer.concat(chunks);
    if (!imageType(image)) throw new UserError(415, 'The preview must be a PNG or WebP image.');
    return store.setThumb(model.id, image);
  });

  type Source = { Params: { id: string; name: string } };
  app.post<Id>('/api/models/:id/source', async (request) => {
    const model = find(request);
    const name = (request.query as { filename?: string }).filename;
    if (!name) throw new UserError(400, 'The file needs a name.');
    return store.attach(model.id, name, streamOf(request, maxBytes));
  });

  app.get<Source>('/api/models/:id/source/:name', async (request, reply) => {
    const model = find(request);
    const source = model.attachments.find((a) => a.name === request.params.name);
    if (!source) throw new UserError(404, 'File not found.');
    reply.headers({
      'Content-Type': 'application/octet-stream',
      'Content-Length': source.size,
      'Content-Disposition': attachment(source.name),
    });
    return reply.send(readable(store.attachmentPath(model.id, source.name)));
  });

  app.delete<Source>('/api/models/:id/source/:name', async (request) => store.detach(find(request).id, request.params.name));

  app.get('/api/backup', async (request, reply) => {
    const models = store.list(request.seesPrivate);
    const zip = new yazl.ZipFile();
    const used = new Set<string>();
    const safe = (name: string) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[. ]+|[. ]+$/g, '') || 'Model';
    for (const model of models) {
      let folder = [...(model.deletedAt ? ['Trash'] : []), ...store.folderPath(model.folder).map(safe), safe(model.name)].join('/');
      if (used.has(folder.toLowerCase())) folder += ` (${model.id.slice(0, 8)})`;
      used.add(folder.toLowerCase());
      const mtime = new Date(model.createdAt);
      zip.addFile(store.stlPath(model.id), `${folder}/${model.fileName}`, { mtime });
      for (const a of model.attachments) zip.addFile(store.attachmentPath(model.id, a.name), `${folder}/source/${a.name}`, { mtime });
    }
    zip.addBuffer(Buffer.from(JSON.stringify(models, null, 2)), 'library.json');
    zip.addBuffer(Buffer.from(JSON.stringify(store.folders, null, 2)), 'folders.json');
    zip.on('error', (error) => (zip.outputStream as unknown as Readable).destroy(error as Error));
    zip.end();
    const day = new Date().toISOString().slice(0, 10);
    reply.headers({ 'Content-Type': 'application/zip', 'Content-Disposition': attachment(`meshelf-models-${day}.zip`) });
    return reply.send(zip.outputStream);
  });

  app.register(fastifyStatic, {
    root: dist,
    wildcard: false,
    preCompressed: true,
    cacheControl: false,
    setHeaders: (reply, file) => {
      const hashed = file.includes(`${path.sep}assets${path.sep}`);
      reply.header('Cache-Control', hashed ? 'public, max-age=31536000, immutable' : 'no-cache');
      // Cutting models apart uses WebAssembly. Only the worker that does it may, and the page itself may not.
      if (path.basename(file).startsWith('split.worker')) reply.header('Content-Security-Policy', `${rules}; script-src 'self' 'wasm-unsafe-eval'`);
    },
  });
  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/') || request.method !== 'GET') return reply.code(404).send({ error: 'Not found.' });
    // A missing script must fail as missing, not arrive as the app's HTML.
    if (request.url.startsWith('/assets/')) return reply.code(404).send('Not found');
    return reply.header('Cache-Control', 'no-cache').sendFile('index.html');
  });

  return app;
}

function streamOf(request: FastifyRequest, maxBytes = Infinity): Readable {
  // Refuse by announced size before reading: cutting an upload off midway would lose the explanation.
  if (Number(request.headers['content-length'] ?? 0) > maxBytes) throw tooLarge(maxBytes);
  const body = request.body as Readable | null;
  if (!body || typeof body.pipe !== 'function') throw new UserError(415, 'Send the file as application/octet-stream.');
  return body;
}

function attachment(name: string) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
}

function imageType(image: Buffer): string | null {
  if (image.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (image.subarray(0, 4).toString('latin1') === 'RIFF' && image.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}
