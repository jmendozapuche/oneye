import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import * as mediasoup from 'mediasoup';
import { WebSocketServer } from 'ws';
import { MEDIA_CODECS, Room } from './room.js';
import { Store, sameKey } from './store.js';

const root = fileURLToPath(new URL('..', import.meta.url));

function lanAddress() {
  const found = Object.values(networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal);
  return found?.address ?? '127.0.0.1';
}

export async function start({
  port = Number(process.env.PORT ?? 3000),
  rtcPort = Number(process.env.RTC_PORT ?? 44444),
  announcedAddress = process.env.ANNOUNCED_IP || lanAddress(),
  dataFile = resolve(root, process.env.DATA_FILE ?? 'data/events.json'),
  tlsCert = process.env.TLS_CERT,
  tlsKey = process.env.TLS_KEY,
  sourceUrl = process.env.SOURCE_URL || 'https://github.com/jmendozapuche/oneye',
  createCode = process.env.CREATE_CODE || null, // si existe, hace falta para crear eventos
  limits = {
    cameras: Number(process.env.MAX_CAMERAS ?? 12),
    viewers: Number(process.env.MAX_VIEWERS ?? 100),
  },
} = {}) {
  const store = new Store(dataFile);
  const worker = await mediasoup.createWorker({ logLevel: 'warn' });
  const listen = { ip: '0.0.0.0', announcedAddress, port: rtcPort };
  const webRtcServer = await worker.createWebRtcServer({
    // TCP es el plan B para redes que bloquean UDP.
    listenInfos: [{ ...listen, protocol: 'udp' }, { ...listen, protocol: 'tcp' }],
  });

  const rooms = new Map(); // id -> Promise<Room>
  function roomFor(event) {
    if (!rooms.has(event.id)) {
      const opening = worker
        .createRouter({ mediaCodecs: MEDIA_CODECS })
        .then((router) => new Room({ event, router, webRtcServer, store, limits }));
      rooms.set(event.id, opening);
      opening.catch(() => rooms.delete(event.id));
    }
    return rooms.get(event.id);
  }

  const publicView = async (event) => {
    const room = await rooms.get(event.id);
    const { id, name, topic, place, location, createdAt, endedAt } = event;
    return {
      id, name, topic, place, location, createdAt, endedAt,
      cameras: endedAt ? 0 : (room?.cameras.length ?? 0),
      viewers: endedAt ? 0 : (room?.viewers.length ?? 0),
    };
  };

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=(self)',
    });
    next();
  });
  app.use(express.json({ limit: '4kb' }));

  app.get('/api/events', async (req, res) => {
    const live = [...store.events.values()].filter((e) => !e.endedAt);
    res.json(await Promise.all(live.map(publicView)));
  });
  app.get('/api/config', (req, res) => res.json({ needsCode: Boolean(createCode) }));
  let misses = []; // códigos fallidos en el último minuto, para frenar a quien los adivine
  app.post('/api/events', (req, res) => {
    if (createCode) {
      misses = misses.filter((at) => Date.now() - at < 60_000);
      if (misses.length >= 20) return res.status(429).json({ error: 'Demasiados intentos. Espera un minuto.' });
      if (!sameKey(req.body?.code, createCode)) {
        misses.push(Date.now());
        return res.status(403).json({ error: 'El código para crear eventos no es correcto' });
      }
    }
    let event;
    try {
      event = store.create(req.body);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    res.status(201).json({ id: event.id, camKey: event.camKey, hostKey: event.hostKey });
  });
  app.get('/api/events/:id', async (req, res) => {
    const event = store.get(req.params.id);
    if (!event) return res.status(404).json({ error: 'No existe ese evento' });
    res.json(await publicView(event));
  });
  app.get('/api/events/:id/host', (req, res) => {
    const event = store.get(req.params.id);
    if (!event) return res.status(404).json({ error: 'No existe ese evento' });
    if (!sameKey(req.get('x-host-key'), event.hostKey)) return res.status(403).json({ error: 'No autorizado' });
    res.json({ camKey: event.camKey, stats: store.stats(event) });
  });
  // La AGPL pide ofrecer el código fuente a quien usa el servicio.
  app.get('/codigo', (req, res) => res.redirect(sourceUrl));
  app.use('/api', (req, res) => res.status(404).json({ error: 'No existe' }));
  app.use(express.static(resolve(root, 'public')));
  app.get(['/', '/nuevo', '/e/:id', '/e/:id/camara', '/e/:id/panel'], (req, res) =>
    res.sendFile(resolve(root, 'public/index.html')),
  );

  const server = tlsCert && tlsKey
    ? createTlsServer({ cert: readFileSync(tlsCert), key: readFileSync(tlsKey) }, app)
    : createServer(app);

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });
  wss.on('connection', (socket) => {
    let peer = null;
    let room = null;
    let joining = false;
    socket.alive = true;
    socket.on('pong', () => { socket.alive = true; });
    socket.on('error', () => {});
    socket.on('close', () => { if (peer) room.leave(peer); });
    socket.on('message', async (raw) => {
      let id;
      try {
        const message = JSON.parse(raw);
        id = message.id;
        let data;
        if (message.method === 'join') {
          if (joining) throw new Error('Ya entraste');
          joining = true;
          const event = store.get(message.data?.eventId);
          if (!event) throw new Error('No existe ese evento');
          if (event.endedAt) throw new Error('Este evento ya terminó');
          room = await roomFor(event);
          if (socket.readyState !== 1) return;
          peer = room.join(socket, message.data);
          data = room.snapshot(peer);
        } else {
          if (!peer) throw new Error('Primero hay que entrar');
          data = await room.handle(peer, message.method, message.data);
        }
        if (socket.readyState === 1) socket.send(JSON.stringify({ id, ok: true, data }));
      } catch (err) {
        if (socket.readyState === 1) socket.send(JSON.stringify({ id, ok: false, error: err.message }));
      }
    });
  });

  // Detecta teléfonos que perdieron la red sin despedirse.
  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (!socket.alive) { socket.terminate(); continue; }
      socket.alive = false;
      socket.ping();
    }
  }, 10_000);

  const housekeeping = setInterval(async () => {
    for (const id of store.prune()) {
      const room = await rooms.get(id);
      rooms.delete(id);
      room?.close('El evento venció');
    }
    store.save();
  }, 30_000);

  await new Promise((done, fail) => server.once('error', fail).listen(port, done));

  async function stop() {
    clearInterval(heartbeat);
    clearInterval(housekeeping);
    for (const socket of wss.clients) socket.terminate();
    // Los cierres de socket suman el tiempo visto; se guarda después.
    await new Promise((done) => { wss.close(); server.close(done); server.closeAllConnections(); });
    store.save();
    worker.close();
  }

  // Sin el proceso de medios no hay video: salir para que el supervisor reinicie.
  worker.on('died', () => { console.error('Murió el proceso de medios'); process.exit(1); });

  return { port: server.address().port, announcedAddress, store, stop, secure: Boolean(tlsCert && tlsKey) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await start();
  console.log(`OnEYE en ${app.secure ? 'https' : 'http'}://localhost:${app.port} (medios en ${app.announcedAddress})`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.stop().then(() => process.exit(0)));
}
