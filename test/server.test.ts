import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { completePrint } from '../shared/defaults.ts';
import type { Model } from '../shared/types.ts';
import { gunzipSync } from 'node:zlib';
import { buildApp } from '../server/app.ts';
import { centred, unpackMesh } from '../shared/mesh.ts';
import { Packer } from '../server/packer.ts';
import { parseStl } from '../shared/stl.ts';
import { Auth } from '../server/auth.ts';
import { safeFileName, Store } from '../server/store.ts';
import { asciiStl, binaryStl, box, cylinder } from './shapes.ts';

let root: string;
let store: Store;
let app: ReturnType<typeof buildApp>;
const MAX = 200_000;

async function start(privatePassword = 'vault-pass') {
  store = new Store(path.join(root, 'data'), MAX);
  await store.open();
  return buildApp({ store, auth: new Auth(await store.secret(), 'site-pass', privatePassword), maxBytes: MAX, dist: path.join(root, 'dist') });
}

before(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'meshelf-'));
  const { mkdir } = await import('node:fs/promises');
  await mkdir(path.join(root, 'dist', 'assets'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'index.html'), '<!doctype html><title>Meshelf</title>');
  app = await start();
});
after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

type Options = { cookie?: string; body?: unknown; headers?: Record<string, string>; ip?: string };
async function call(method: string, url: string, { cookie, body, headers = {}, ip = '10.0.0.1' }: Options = {}) {
  const binary = body instanceof Uint8Array || typeof body === 'string';
  const response = await app.inject({
    method: method as 'GET',
    url,
    remoteAddress: ip,
    headers: {
      ...(body === undefined ? {} : { 'content-type': binary ? 'application/octet-stream' : 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    payload: body === undefined ? undefined : binary ? Buffer.from(body as Uint8Array) : JSON.stringify(body),
  });
  return { status: response.statusCode, headers: response.headers, raw: response.rawPayload, json: <T = any>() => response.json() as T };
}
async function signIn(password: string, ip?: string) {
  const response = await call('POST', '/api/login', { body: { password }, ip });
  assert.equal(response.status, 200);
  return String(response.headers['set-cookie']).split(';')[0];
}
const upload = (cookie: string, name: string, bytes: unknown, extra = '') =>
  call('POST', `/api/models?filename=${encodeURIComponent(name)}&units=mm${extra}`, { cookie, body: bytes });

test('nothing is readable without the password', async () => {
  for (const url of ['/api/models', '/api/settings', '/api/backup', '/api/models/00000000-0000-4000-8000-000000000000/file']) {
    assert.equal((await call('GET', url)).status, 401, url);
  }
  assert.equal((await call('POST', '/api/models?filename=a.stl', { body: binaryStl(box(1, 1, 1)) })).status, 401);
  assert.equal((await call('POST', '/api/private/unlock', { body: { password: 'vault-pass' } })).status, 401);
  assert.deepEqual((await call('GET', '/api/session')).json(), { signedIn: false, privateEnabled: false, privateUnlocked: false, maxUpload: MAX, publicUrl: '' });
  const forged = `meshelf_session=abc.${Date.now() + 1e9}.AAAA`;
  assert.equal((await call('GET', '/api/models', { cookie: forged })).status, 401);
});

test('the sign-in cookie cannot be read by scripts or sent from other sites', async () => {
  const response = await call('POST', '/api/login', { body: { password: 'site-pass' } });
  const header = String(response.headers['set-cookie']);
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Strict/);
  const cookie = header.split(';')[0];
  const cross = await call('POST', '/api/logout', { cookie, headers: { 'sec-fetch-site': 'same-site' } });
  assert.equal(cross.status, 403);
});

test('guessing passwords gets blocked', async () => {
  for (let i = 0; i < 10; i++) {
    assert.equal((await call('POST', '/api/login', { body: { password: `guess${i}` }, ip: '10.9.9.9' })).status, 401);
  }
  const blocked = await call('POST', '/api/login', { body: { password: 'site-pass' }, ip: '10.9.9.9' });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers['retry-after']) > 0);
  await signIn('site-pass', '10.0.0.2');
});

test('a model keeps its exact bytes, name, tags and measurements', async () => {
  const cookie = await signIn('site-pass');
  const bytes = binaryStl(box(20, 30, 40));
  const created = await upload(cookie, 'Панта_ляво_v2.stl', bytes);
  assert.equal(created.status, 201);
  const model = created.json<Model>();
  assert.equal(model.name, 'Панта ляво v2');
  assert.equal(model.stats.triangles, 12);
  assert.equal(Math.round(model.stats.volume), 24_000);

  const file = await call('GET', `/api/models/${model.id}/file`, { cookie });
  assert.deepEqual(Buffer.from(file.raw), Buffer.from(bytes));
  assert.match(String(file.headers['content-disposition']), /filename\*=UTF-8''%D0/);

  const measurements = [{ id: 'm1', kind: 'distance', points: [[0, 0, 0], [1, 2, 3]] }];
  const patched = await call('PATCH', `/api/models/${model.id}`, {
    cookie,
    body: { name: ' Hinge ', tags: ['Door', 'door', ' left  side '], measurements, notes: 'M4 screws' },
  });
  assert.equal(patched.status, 200);
  assert.deepEqual(patched.json().tags, ['Door', 'left side']);

  await app.close();
  app = await start();
  const again = (await call('GET', `/api/models/${model.id}`, { cookie })).json<Model>();
  assert.equal(again.name, 'Hinge');
  assert.deepEqual(again.measurements, measurements);
});

test('bad uploads and bad edits are refused and leave nothing behind', async () => {
  const cookie = await signIn('site-pass');
  const count = (await call('GET', '/api/models', { cookie })).json().length;
  assert.equal((await upload(cookie, 'a.stl', Buffer.from('not a model'))).status, 415);
  assert.equal((await upload(cookie, 'a.stl', new TextEncoder().encode('solid x facet\nendsolid'))).status, 415);
  assert.equal((await upload(cookie, 'big.stl', binaryStl(cylinder(5, 5, 2000)))).status, 413);
  assert.equal((await call('GET', '/api/models', { cookie })).json().length, count);
  assert.deepEqual(await readdir(path.join(root, 'data', 'incoming')), []);

  const id = (await call('GET', '/api/models', { cookie })).json()[0].id;
  for (const body of [{ name: '' }, { units: 'parsec' }, { color: 'red' }, { tags: 'x' }, { orientation: [0, 0, 0, 0] }, { measurements: [{ id: 'x', kind: 'nope' }] }]) {
    assert.equal((await call('PATCH', `/api/models/${id}`, { cookie, body })).status, 400, JSON.stringify(body));
  }
  assert.equal((await call('GET', '/api/models/..%2f..%2fsettings.json/file', { cookie })).status, 404);
});

test('AutoCAD text files are accepted and duplicates are pointed out', async () => {
  const cookie = await signIn('site-pass');
  const text = new TextEncoder().encode(asciiStl(cylinder(5, 10, 24)));
  const first = await upload(cookie, 'pin.stl', text);
  assert.equal(first.status, 201);
  const second = await upload(cookie, 'pin copy.stl', text);
  assert.equal(second.status, 409);
  assert.equal(second.json().duplicateOf, first.json().id);
  assert.equal((await upload(cookie, 'pin copy.stl', text, '&duplicate=1')).status, 201);
});

test('AutoCAD source files are stored next to the model', async () => {
  const cookie = await signIn('site-pass');
  const model = (await upload(cookie, 'bracket.stl', binaryStl(box(3, 4, 5)))).json<Model>();
  const added = await call('POST', `/api/models/${model.id}/source?filename=${encodeURIComponent('../../bracket.dwg')}`, { cookie, body: 'AC1032 drawing' });
  assert.deepEqual(added.json().attachments.map((a: { name: string }) => a.name), ['bracket.dwg']);
  const back = await call('GET', `/api/models/${model.id}/source/bracket.dwg`, { cookie });
  assert.equal(back.raw.toString(), 'AC1032 drawing');
  assert.equal((await call('DELETE', `/api/models/${model.id}/source/bracket.dwg`, { cookie })).json().attachments.length, 0);
});

test('deleting goes through the trash', async () => {
  const cookie = await signIn('site-pass');
  const model = (await upload(cookie, 'temp.stl', binaryStl(box(7, 7, 7)))).json<Model>();
  assert.equal((await call('DELETE', `/api/models/${model.id}?forever=1`, { cookie })).status, 409);
  assert.ok((await call('DELETE', `/api/models/${model.id}`, { cookie })).json().deletedAt);
  assert.equal((await call('POST', `/api/models/${model.id}/restore`, { cookie })).json().deletedAt, null);
  await call('DELETE', `/api/models/${model.id}`, { cookie });
  assert.equal((await call('DELETE', `/api/models/${model.id}?forever=1`, { cookie })).status, 204);
  assert.equal((await call('GET', `/api/models/${model.id}`, { cookie })).status, 404);
});

test('a locked private model cannot be told apart from a missing one', async () => {
  const owner = await signIn('vault-pass', '10.0.0.3');
  const guest = await signIn('site-pass', '10.0.0.4');
  assert.equal((await call('GET', '/api/session', { cookie: owner })).json().privateUnlocked, true);
  assert.equal((await call('GET', '/api/session', { cookie: guest })).json().privateUnlocked, false);

  const bytes = binaryStl(box(11, 12, 13));
  assert.equal((await upload(guest, 'secret.stl', bytes, '&private=1')).status, 403);
  const secret = (await upload(owner, 'secret.stl', bytes, '&private=1')).json<Model>();
  assert.equal(secret.private, true);
  await call('PUT', `/api/models/${secret.id}/thumb`, { cookie: owner, body: Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG....')]) });
  await call('POST', `/api/models/${secret.id}/source?filename=secret.dwg`, { cookie: owner, body: 'dwg' });

  const missing = '00000000-0000-4000-8000-000000000000';
  const probes: [string, string, unknown?][] = [
    ['GET', ''], ['GET', '/file'], ['GET', '/thumb'], ['GET', '/source/secret.dwg'],
    ['PATCH', '', { private: false }], ['DELETE', ''], ['POST', '/restore', {}],
    ['DELETE', '/source/secret.dwg'],
  ];
  for (const [method, tail, body] of probes) {
    const locked = await call(method, `/api/models/${secret.id}${tail}`, { cookie: guest, body });
    const absent = await call(method, `/api/models/${missing}${tail}`, { cookie: guest, body });
    assert.equal(locked.status, 404, `${method} ${tail}`);
    assert.deepEqual(locked.raw, absent.raw, `${method} ${tail}`);
  }
  assert.ok(!JSON.stringify((await call('GET', '/api/models', { cookie: guest })).json()).includes(secret.id));
  const backup = await call('GET', '/api/backup', { cookie: guest });
  assert.equal(backup.raw.subarray(0, 2).toString(), 'PK');
  assert.ok(!backup.raw.includes('secret'));
  assert.ok((await call('GET', '/api/backup', { cookie: owner })).raw.includes('secret'));
  // The duplicate check must not give it away either.
  assert.equal((await upload(guest, 'same.stl', bytes)).status, 201);
  assert.equal((await call('GET', `/api/models/${secret.id}/file`, { cookie: owner })).headers['cache-control'], 'no-store');
});

test('unlocking needs the second password and locking hides models again', async () => {
  const cookie = await signIn('site-pass', '10.0.0.5');
  const visible = async () => (await call('GET', '/api/models', { cookie })).json<Model[]>().filter((m) => m.private).length;
  assert.equal(await visible(), 0);
  const wrong = await call('POST', '/api/private/unlock', { cookie, body: { password: 'site-pass' }, ip: '10.0.0.5' });
  assert.equal(wrong.status, 401);
  assert.equal(await visible(), 0);
  assert.equal((await call('POST', '/api/private/unlock', { cookie, body: { password: 'vault-pass' }, ip: '10.0.0.5' })).status, 200);
  assert.equal(await visible(), 1);
  await call('POST', '/api/private/lock', { cookie });
  assert.equal(await visible(), 0);
});

const addBox = async (cookie: string, name: string, size: number, query = '') =>
  (await call('POST', `/api/models?filename=${name}.stl${query}`, { cookie, body: binaryStl(box(size, size + 1, size + 2)) })).json();

test('folders hold models and other folders, and deleting one never deletes a model', async () => {
  const cookie = await signIn('site-pass');
  const make = (name: unknown, parent: unknown = null) => call('POST', '/api/folders', { cookie, body: { name, parent } });
  const machines = (await make('  Machines ')).json();
  assert.equal(machines.name, 'Machines');
  const printer = (await make('Printer', machines.id)).json();
  assert.equal((await make('machines')).status, 409);
  assert.equal((await make('Printer')).status, 201, 'the same name is fine in another place');
  assert.equal((await make(' ')).status, 400);
  assert.equal((await make('Lost', 'nowhere')).status, 404);

  const model = await addBox(cookie, 'foldered', 31, `&folder=${printer.id}`);
  assert.equal(model.folder, printer.id);
  assert.equal((await call('PATCH', `/api/models/${model.id}`, { cookie, body: { folder: 'nowhere' } })).status, 404);

  assert.equal((await call('PATCH', `/api/folders/${printer.id}`, { cookie, body: { name: 'Ender' } })).json().name, 'Ender');
  const move = (id: string, parent: unknown) => call('PATCH', `/api/folders/${id}`, { cookie, body: { parent } });
  assert.equal((await move(machines.id, printer.id)).status, 409, 'not into a folder of its own');
  assert.equal((await move(machines.id, machines.id)).status, 409);
  assert.equal((await move(machines.id, 'nowhere')).status, 404);
  assert.equal((await move(printer.id, null)).json().parent, null);
  assert.equal((await move(printer.id, machines.id)).json().parent, machines.id);
  assert.equal((await call('DELETE', `/api/folders/${machines.id}`, { cookie })).status, 204);
  const left = (await call('GET', '/api/folders', { cookie })).json();
  assert.equal(left.find((f: { id: string }) => f.id === printer.id).parent, null);

  const again = new Store(path.join(root, 'data'), MAX);
  await again.open();
  assert.deepEqual(again.folderPath(model.folder), ['Ender'], 'folders survive a restart');

  await call('DELETE', `/api/folders/${printer.id}`, { cookie });
  assert.equal((await call('GET', `/api/models/${model.id}`, { cookie })).json().folder, null);
  assert.equal((await call('GET', '/api/folders')).status, 401);
});

test('a shared link opens one model for reading, and nothing else', async () => {
  const cookie = await signIn('vault-pass');
  const model = await addBox(cookie, 'shared', 41);
  await call('PATCH', `/api/models/${model.id}`, { cookie, body: { notes: 'secret supplier', tags: ['client x'] } });
  assert.equal((await call('POST', `/api/models/${model.id}/share`)).status, 401);
  const { share } = (await call('POST', `/api/models/${model.id}/share`, { cookie })).json();
  assert.ok(share.token.length >= 32);
  assert.equal((await call('POST', `/api/models/${model.id}/share`, { cookie })).json().share.token, share.token, 'sharing twice keeps the link');

  const url = `/api/shared/${share.token}`;
  const seen = await call('GET', url);
  assert.equal(seen.status, 200);
  assert.equal(seen.json().model.name, 'shared');
  assert.doesNotMatch(seen.raw.toString(), /supplier|client x|pricePer|attachments/);
  assert.ok(!seen.raw.toString().includes(model.id), 'the link does not reveal the id');
  assert.deepEqual((await call('GET', `${url}/file`)).raw, Buffer.from(binaryStl(box(41, 42, 43))));
  for (const [method, path] of [['GET', `/api/models/${model.id}`], ['GET', '/api/models'], ['GET', '/api/settings'], ['DELETE', url], ['PATCH', url], ['GET', '/api/shared']]) {
    assert.equal((await call(method, path)).status, 401, `${method} ${path}`);
  }
  assert.equal((await call('GET', `${url}x`)).status, 404);
  assert.equal((await call('GET', '/api/shared/undefined')).status, 404);

  await call('DELETE', `/api/models/${model.id}`, { cookie });
  assert.equal((await call('GET', `${url}/file`)).status, 404, 'not from the trash');
  await call('POST', `/api/models/${model.id}/restore`, { cookie });
  assert.equal((await call('GET', url)).status, 200);

  await call('PATCH', `/api/models/${model.id}`, { cookie, body: { private: true } });
  assert.equal((await call('GET', url)).status, 404, 'making it private ends the link');
  assert.equal((await call('POST', `/api/models/${model.id}/share`, { cookie })).status, 409);
  await call('PATCH', `/api/models/${model.id}`, { cookie, body: { private: false } });
  assert.equal((await call('GET', url)).status, 404, 'and the old link stays dead');

  const second = (await call('POST', `/api/models/${model.id}/share`, { cookie })).json().share.token;
  assert.notEqual(second, share.token);
  assert.equal((await call('DELETE', `/api/models/${model.id}/share`, { cookie })).json().share, null);
  assert.equal((await call('GET', `/api/shared/${second}`)).status, 404);
});

test('the viewer gets a small exact copy that browsers may keep, except for private models', async () => {
  const cookie = await signIn('vault-pass');
  const model = await addBox(cookie, 'packed', 43);
  const gzip = { 'accept-encoding': 'gzip' };
  const answer = await call('GET', `/api/models/${model.id}/mesh`, { cookie, headers: gzip });
  assert.equal(answer.status, 200);
  assert.match(String(answer.headers['cache-control']), /immutable/);
  assert.equal(Number(answer.headers['content-length']), answer.raw.length);
  const full = gunzipSync(answer.raw);
  assert.equal(Number(answer.headers['x-full-size']), full.length);
  const { positions } = unpackMesh(full.buffer.slice(full.byteOffset, full.byteOffset + full.length) as ArrayBuffer);
  assert.deepEqual(positions, centred(parseStl(binaryStl(box(43, 44, 45)).buffer)).positions);

  // Without gzip there is nothing to send, and the page asks for the STL instead.
  assert.equal((await call('GET', `/api/models/${model.id}/mesh`, { cookie })).status, 204);
  await call('PATCH', `/api/models/${model.id}`, { cookie, body: { private: true } });
  assert.equal((await call('GET', `/api/models/${model.id}/mesh`, { cookie, headers: gzip })).headers['cache-control'], 'no-store');
  const visitor = await signIn('site-pass');
  assert.equal((await call('GET', `/api/models/${model.id}/mesh`, { cookie: visitor, headers: gzip })).status, 404);
});

test('a new size is saved with the model while the uploaded file stays as it was', async () => {
  const cookie = await signIn('site-pass');
  const file = binaryStl(box(10, 20, 30, [5, 5, 5]));
  const { id } = (await upload(cookie, 'resize.stl', file)).json<Model>();
  const measurements = [
    { id: 'a', kind: 'distance', points: [[0, 0, 0], [10, 0, 0]], gap: 10 },
    { id: 'b', kind: 'circle', center: [0, 0, 5], normal: [0, 0, 1], radius: 4 },
  ];
  await call('PATCH', `/api/models/${id}`, { cookie, body: { measurements } });

  const double = (await call('PATCH', `/api/models/${id}`, { cookie, body: { scale: [2, 2, 2] } })).json<Model>();
  assert.deepEqual(double.stats.max.map((hi, k) => hi - double.stats.min[k]), [20, 40, 60]);
  assert.ok(Math.abs(double.stats.volume - 48_000) < 0.1);
  assert.ok(Math.abs(double.stats.area - 4 * 2 * (200 + 300 + 600)) < 0.1);
  assert.deepEqual(double.measurements, [
    { id: 'a', kind: 'distance', points: [[0, 0, 0], [20, 0, 0]], gap: 20 },
    { id: 'b', kind: 'circle', center: [0, 0, 10], normal: [0, 0, 1], radius: 8 },
  ]);

  assert.deepEqual(new Uint8Array((await call('GET', `/api/models/${id}/file`, { cookie })).raw), file);
  const resized = await call('GET', `/api/models/${id}/file?size=saved`, { cookie });
  assert.match(String(resized.headers['content-disposition']), /resize \(resized\)\.stl/);
  assert.equal(Number(resized.headers['content-length']), resized.raw.length);
  const corners = parseStl(resized.raw.buffer.slice(resized.raw.byteOffset, resized.raw.byteOffset + resized.raw.length) as ArrayBuffer);
  assert.deepEqual(corners, parseStl(file.buffer).map((v) => v * 2));

  // Stretched one way only, a round hole is no longer round, so its diameter goes.
  const tall = (await call('PATCH', `/api/models/${id}`, { cookie, body: { scale: [2, 4, 2] } })).json<Model>();
  assert.deepEqual(tall.measurements.map((m) => m.id), ['a']);
  const back = (await call('PATCH', `/api/models/${id}`, { cookie, body: { scale: [1, 1, 1] } })).json<Model>();
  assert.ok(Math.abs(back.stats.volume - 6000) < 0.01);
  for (const scale of [[0, 1, 1], [1, 1], [1, 1, 1e9], [1, 1, -1], 'big']) {
    assert.equal((await call('PATCH', `/api/models/${id}`, { cookie, body: { scale } })).status, 400);
  }

  // A shared link hands out the saved size.
  await call('PATCH', `/api/models/${id}`, { cookie, body: { scale: [3, 3, 3] } });
  const { token } = (await call('POST', `/api/models/${id}/share`, { cookie })).json().share;
  assert.deepEqual((await call('GET', `/api/shared/${token}`)).json().model.scale, [3, 3, 3]);
  const guest = (await call('GET', `/api/shared/${token}/file`)).raw;
  assert.equal(Math.max(...parseStl(guest.buffer.slice(guest.byteOffset, guest.byteOffset + guest.length) as ArrayBuffer)), 3 * Math.max(...parseStl(file.buffer)));
});

test('text STLs can be resized too', async () => {
  const cookie = await signIn('site-pass');
  const { id } = (await upload(cookie, 'text.stl', asciiStl(box(7, 8, 9)))).json<Model>();
  await call('PATCH', `/api/models/${id}`, { cookie, body: { scale: [0.5, 0.5, 0.5] } });
  const { raw } = await call('GET', `/api/models/${id}/file?size=saved`, { cookie });
  const corners = parseStl(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length) as ArrayBuffer);
  assert.deepEqual(corners, parseStl(binaryStl(box(7, 8, 9)).buffer).map((v) => v / 2));
});

test('a saved rotation comes along in the download, together with the size', async () => {
  const cookie = await signIn('site-pass');
  const file = binaryStl(box(9, 19, 29, [4, 5, 6]));
  const { id } = (await upload(cookie, 'turn.stl', file)).json<Model>();
  const get = async (url: string) => {
    const { raw, headers } = await call('GET', url, { cookie });
    return { corners: parseStl(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length) as ArrayBuffer), name: String(headers['content-disposition']), raw };
  };
  const drawn = parseStl(file.buffer);
  assert.deepEqual(new Uint8Array((await get(`/api/models/${id}/file?size=saved`)).raw), file, 'untouched while it lies as it was drawn');

  // A quarter turn around X: what pointed up now points to the front.
  const half = Math.SQRT1_2;
  await call('PATCH', `/api/models/${id}`, { cookie, body: { orientation: [half, 0, 0, half] } });
  const turned = await get(`/api/models/${id}/file?size=saved`);
  assert.match(turned.name, /turn \(rotated\)\.stl/);
  assert.deepEqual([...turned.corners], [...drawn].map((_, i, a) => (i % 3 === 0 ? a[i] : i % 3 === 1 ? -a[i + 1] + 0 : a[i - 1])));
  await call('PATCH', `/api/models/${id}`, { cookie, body: { scale: [1, 1, 2] } });
  const both = await get(`/api/models/${id}/file?size=saved`);
  assert.match(both.name, /turn \(resized\)\.stl/);
  assert.deepEqual([...both.corners], [...drawn].map((_, i, a) => (i % 3 === 0 ? a[i] : i % 3 === 1 ? -2 * a[i + 1] + 0 : a[i - 1])), 'resized first, then turned');
  assert.deepEqual(new Uint8Array((await get(`/api/models/${id}/file`)).raw), file, 'the uploaded file stays as it was');
});

test('cuts are saved with the model, follow its size and stay out of shared links', async () => {
  const cookie = await signIn('site-pass');
  const { id } = (await upload(cookie, 'cuts.stl', binaryStl(box(11, 21, 31)))).json<Model>();
  const save = (split: unknown) => call('PATCH', `/api/models/${id}`, { cookie, body: { split } });
  const cut = { id: 'one', at: [1, 2, 3], normal: [0, 0, 2], whole: true, peg: 'down', other: 'dropped' };
  assert.deepEqual((await save({ pegs: true, gap: 0.2, cuts: [cut] })).json<Model>().split, {
    pegs: true, gap: 0.2, cuts: [{ id: 'one', at: [1, 2, 3], normal: [0, 0, 1], whole: true, peg: 'down' }],
  });
  const large = (await call('PATCH', `/api/models/${id}`, { cookie, body: { scale: [2, 2, 2] } })).json<Model>();
  assert.deepEqual(large.split!.cuts[0].at, [2, 4, 6]);
  assert.equal(large.split!.gap, 0.2);
  const seam = Array.from({ length: 8 }, (_, i) => [i, 0, 0]);
  const curved = (points: unknown) => save({ pegs: true, gap: 0.2, cuts: [{ ...cut, seam: points }] });
  assert.deepEqual((await curved(seam)).json<Model>().split!.cuts[0].seam, seam);
  for (const wrong of [5, seam.slice(1), Array(401).fill([0, 0, 0]), [...seam, [1, 2]], [...seam, [1, 2, 'x']]]) assert.equal((await curved(wrong)).status, 400);
  const { token } = (await call('POST', `/api/models/${id}/share`, { cookie })).json().share;
  assert.equal('split' in (await call('GET', `/api/shared/${token}`)).json().model, false);
  for (const wrong of [5, {}, { pegs: true, gap: 9, cuts: [] }, { pegs: true, gap: 0.2, cuts: [{ ...cut, normal: [0, 0, 0] }] }, { pegs: true, gap: 0.2, cuts: [{ ...cut, at: [1, 2] }] }, { pegs: true, gap: 0.2, cuts: Array(201).fill(cut) }]) {
    assert.equal((await save(wrong)).status, 400, JSON.stringify(wrong)?.slice(0, 60));
  }
  assert.equal((await save(null)).json<Model>().split, null);
});

test('a model that is being opened is prepared before the ones that can wait', async () => {
  const dir = path.join(root, 'queue');
  await (await import('node:fs/promises')).mkdir(dir, { recursive: true });
  const from = path.join(dir, 'a.stl');
  await writeFile(from, binaryStl(box(3, 4, 5)));
  const packer = new Packer();
  const order: string[] = [];
  const add = (id: string, waiting: boolean, source = from) =>
    packer.pack({ id, triangles: 12, from: source, to: path.join(dir, id) }, waiting).then((file) => order.push(file ? id : 'none'), () => order.push(`${id} failed`));
  await Promise.all([add('first', false), add('second', false), add('broken', false, path.join(dir, 'missing.stl')), add('last', false), add('opened', true), add('last', true)]);
  assert.deepEqual(order, ['first', 'last', 'last', 'opened', 'second', 'broken failed']);
});

test('every answer names the version, so an open tab notices an update', async () => {
  const before = (await call('GET', '/api/health')).headers['x-meshelf-version'];
  assert.match(String(before), /^[0-9a-f]{12}$/);
  await writeFile(path.join(root, 'dist', 'index.html'), '<!doctype html><title>Meshelf, newer</title>');
  const newer = await start();
  const after = (await newer.inject('/api/health')).headers['x-meshelf-version'];
  await newer.close();
  assert.notEqual(after, before);
});

test('a library saved by the first version opens unchanged', async () => {
  const { mkdir, readFile } = await import('node:fs/promises');
  const id = '00000000-0000-4000-8000-000000000001';
  const dir = path.join(root, 'old', 'models', id);
  await mkdir(dir, { recursive: true });
  const meta = { id, name: 'Old one', private: false, deletedAt: null, createdAt: '2026-12-16T00:00:00.000Z', tags: ['a'], print: { process: 'resin', resin: { wall: 3 } } };
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta));
  const old = new Store(path.join(root, 'old'), MAX);
  await old.open();
  assert.deepEqual(old.list(false), [{ ...meta, print: completePrint(meta.print), folder: null, share: null, scale: [1, 1, 1], split: null }]);
  assert.equal(await readFile(path.join(dir, 'meta.json'), 'utf8'), JSON.stringify(meta));
});

test('without PRIVATE_PASSWORD the feature is off and an empty password opens nothing', async () => {
  await app.close();
  app = await start('');
  const cookie = await signIn('site-pass', '10.0.0.6');
  assert.equal((await call('GET', '/api/session', { cookie })).json().privateEnabled, false);
  assert.equal((await call('POST', '/api/private/unlock', { cookie, body: { password: '' } })).status, 400);
  assert.equal((await call('POST', '/api/login', { body: { password: '' }, ip: '10.0.0.6' })).status, 401);
  assert.equal((await call('GET', '/api/models', { cookie })).json<Model[]>().filter((m) => m.private).length, 0);
  await app.close();
  app = await start();
});

test('changing the site password signs every device out', async () => {
  const cookie = await signIn('site-pass', '10.0.0.7');
  await app.close();
  app = buildApp({ store, auth: new Auth(await store.secret(), 'new-pass', 'vault-pass'), maxBytes: MAX, dist: path.join(root, 'dist') });
  assert.equal((await call('GET', '/api/models', { cookie })).status, 401);
});

test('behind a proxy, wrong passwords only block the address they came from', async () => {
  for (const proxies of [0, 1]) {
    const front = buildApp({ store, auth: new Auth(await store.secret(), 'site-pass', ''), maxBytes: MAX, dist: path.join(root, 'dist'), proxies });
    const login = async (password: string, forwarded: string) =>
      (await front.inject({ method: 'POST', url: '/api/login', payload: { password }, headers: { 'x-forwarded-for': forwarded } })).statusCode;
    for (let i = 0; i < 10; i++) await login('guess', `1.1.1.${i}, 9.9.9.9`);
    assert.equal(await login('site-pass', '9.9.9.9'), 429, 'the guesser waits, whatever address it claims');
    assert.equal(await login('site-pass', '8.8.8.8'), proxies ? 200 : 429);
    await front.close();
  }
});

test('file names are made safe without losing other alphabets', () => {
  assert.equal(safeFileName('..\\..\\windows\\system32\\x.dwg'), 'x.dwg');
  assert.equal(safeFileName('../../etc/passwd'), 'passwd');
  assert.equal(safeFileName('Зъбно колело.dwg'), 'Зъбно колело.dwg');
  assert.equal(safeFileName('...'), 'file');
  assert.equal(safeFileName(`${'a'.repeat(300)}.dwg`).length, 150);
});
