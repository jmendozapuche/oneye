import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { start } from '../server/index.js';
import { Store, freeSpot, parseSpot } from '../server/store.js';

let app, base;
const dataFile = join(mkdtempSync(join(tmpdir(), 'oneye-')), 'events.json');

before(async () => {
  app = await start({ port: 0, rtcPort: 45001, announcedAddress: '127.0.0.1', dataFile, limits: { cameras: 1, viewers: 2 } });
  base = `http://127.0.0.1:${app.port}`;
});
after(() => app.stop());

const create = async (body) => {
  const res = await fetch(`${base}/api/events`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

async function connect(data) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
  await new Promise((done) => ws.once('open', done));
  let next = 1;
  const call = (method, params) => new Promise((done) => {
    const id = next++;
    const listener = (raw) => {
      const message = JSON.parse(raw);
      if (message.id !== id) return;
      ws.off('message', listener);
      done(message);
    };
    ws.on('message', listener);
    ws.send(JSON.stringify({ id, method, data: params }));
  });
  return { ws, call, joined: await call('join', data) };
}
const pos = { x: 0, y: 1 };
const session = (n) => String(n).padStart(16, 's');

test('la API pública no filtra las claves', async () => {
  const { status, body } = await create({ name: '  Final   del torneo ', topic: 'deporte', location: { lat: 4.123456, lng: -74.5 } });
  assert.equal(status, 201);
  const event = await (await fetch(`${base}/api/events/${body.id}`)).json();
  assert.equal(event.name, 'Final del torneo');
  assert.deepEqual(event.location, { lat: 4.123, lng: -74.5 });
  const list = await (await fetch(`${base}/api/events`)).text();
  for (const secret of [body.camKey, body.hostKey]) {
    assert.ok(!JSON.stringify(event).includes(secret));
    assert.ok(!list.includes(secret));
  }
  assert.equal((await fetch(`${base}/api/events/${body.id}/host`)).status, 403);
  assert.equal((await fetch(`${base}/api/events/${body.id}/host`, { headers: { 'x-host-key': body.hostKey } })).status, 200);
});

test('un evento sin nombre se rechaza', async () => {
  assert.equal((await create({ name: '   ' })).status, 400);
});

test('roles, claves y límites', async () => {
  const { body } = await create({ name: 'Permisos' });
  const eventId = body.id;
  const bad = await connect({ eventId, role: 'camera', key: 'x', session: session(1) });
  assert.match(bad.joined.error, /enlace de cámara/);
  assert.equal((await bad.call('comment', { text: 'hola' })).ok, false);

  const cam = await connect({ eventId, role: 'camera', key: body.camKey, session: session(2), pos });
  assert.ok(cam.joined.ok);
  const second = await connect({ eventId, role: 'camera', key: body.camKey, session: session(3), pos });
  assert.match(second.joined.error, /máximo de cámaras/);

  const viewer = await connect({ eventId, role: 'viewer', session: session(4) });
  for (const method of ['endEvent', 'removeCamera', 'deleteComment', 'produce', 'moveCamera', 'reportDelay', 'place']) {
    assert.equal((await viewer.call(method, {})).error, 'No permitido', method);
  }
  assert.ok((await viewer.call('comment', { author: 'Ana', text: 'hola' })).ok);
  assert.match((await viewer.call('comment', { text: 'otra' })).error, /Espera/);

  // La misma sesión reemplaza a la anterior y no consume otro cupo.
  const again = await connect({ eventId, role: 'camera', key: body.camKey, session: session(2), pos });
  assert.ok(again.joined.ok);
  for (const c of [bad, cam, second, viewer, again]) c.ws.close();
});

test('las métricas ignoran a quien nunca tuvo opción de cambiar', () => {
  const store = new Store(join(tmpdir(), `oneye-none-${process.pid}.json`));
  const event = store.create({ name: 'x' });
  assert.equal(store.stats(event).switchRate, null);
  store.viewer(event, 'a').switches = 4;
  store.viewer(event, 'a').hadChoice = true;
  store.viewer(event, 'b').hadChoice = true;
  store.viewer(event, 'c');
  const stats = store.stats(event);
  assert.equal(stats.uniqueViewers, 3);
  assert.equal(stats.switchRate, 0.5);
  assert.equal(stats.switchesPerViewer, 2);
});

test('los eventos sobreviven a un reinicio y vencen', async () => {
  const { body } = await create({ name: 'Persistente' });
  const copy = new Store(dataFile);
  assert.equal(copy.get(body.id).camKey, body.camKey);
  assert.ok(copy.prune(Date.now() + 25 * 60 * 60 * 1000).includes(body.id));
  assert.equal(copy.get(body.id), undefined);
});

test('el lugar en el plano se valida y se recorta', () => {
  assert.deepEqual(parseSpot({ x: 0.12345, y: 7 }), { x: 0.123, y: 1 });
  for (const bad of [null, {}, { x: '1', y: 0 }, { x: NaN, y: 0 }]) assert.throws(() => parseSpot(bad));
});

test('sin brújula, cada cámara recibe un lado distinto', () => {
  const taken = [];
  for (let i = 0; i < 9; i++) taken.push(freeSpot(i % 2 === 0, taken));
  const angles = taken.map(({ x, y }) => Math.round((Math.atan2(y, x) * 180) / Math.PI));
  assert.equal(new Set(angles).size, 9);
  assert.ok(Math.hypot(taken[0].x, taken[0].y) < 0.4 && Math.hypot(taken[1].x, taken[1].y) > 0.8);
});

test('con código, solo quien lo tiene crea eventos', async () => {
  const locked = await start({ port: 0, rtcPort: 45003, announcedAddress: '127.0.0.1', createCode: 'secreto',
    dataFile: join(mkdtempSync(join(tmpdir(), 'oneye-')), 'events.json') });
  const url = `http://127.0.0.1:${locked.port}/api`;
  const post = async (code) => (await fetch(`${url}/events`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'x', code }),
  })).status;
  try {
    assert.deepEqual(await (await fetch(`${url}/config`)).json(), { needsCode: true });
    assert.equal(await post('secreto'), 201);
    for (let i = 0; i < 20; i++) assert.equal(await post(i ? 'mal' : undefined), 403);
    assert.equal(await post('secreto'), 429);
  } finally { await locked.stop(); }
});

test('la página ofrece su código fuente', async () => {
  const res = await fetch(`${base}/codigo`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location'), /^https:/);
});
