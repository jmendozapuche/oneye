// Una sala por evento activo: conecta cámaras y espectadores a través del SFU.
import { randomUUID } from 'node:crypto';
import { sameKey, cleanText, freeSpot, parseSpot } from './store.js';

export const MEDIA_CODECS = [
  { kind: 'audio', mimeType: 'audio/opus', clockRate: 48000, channels: 2 },
  // VP8 lo soportan todos los navegadores y permite simulcast.
  { kind: 'video', mimeType: 'video/VP8', clockRate: 90000 },
];

const LOW = { spatialLayer: 0, temporalLayer: 2 };
const MID = { spatialLayer: 1, temporalLayer: 2 };
const HIGH = { spatialLayer: 2, temporalLayer: 2 };

const describe = ({ id, name, pos, delay }) => ({ id, name, pos, delay });

class Peer {
  constructor(socket, role, session, name) {
    Object.assign(this, { id: randomUUID(), socket, role, session, name });
    this.transports = new Map();
    this.producers = new Map(); // kind -> producer
    this.consumers = new Map(); // id -> { consumer, cameraId }
    this.mainId = null;
    this.nearby = new Set(); // cámaras vecinas a la principal
    this.restId = null; // última cámara en la que se detuvo
    this.delay = 0; // ms que tarda una cámara en llegar al servidor
    this.joinedAt = Date.now();
    this.lastComment = 0;
  }

  /** Calidad y sonido según lo cerca que esté una cámara de verse. */
  async tune({ consumer, cameraId, ready }) {
    const isMain = cameraId === this.mainId;
    const isNearby = this.nearby.has(cameraId);
    if (consumer.kind === 'video') await consumer.setPreferredLayers(isMain ? HIGH : isNearby ? MID : LOW);
    if (!ready) return;
    if (consumer.kind === 'video' || isMain || isNearby) await consumer.resume();
    else await consumer.pause();
  }

  send(event, data) {
    if (this.socket.readyState === 1) this.socket.send(JSON.stringify({ event, data }));
  }
}

export class Room {
  constructor({ event, router, webRtcServer, store, limits }) {
    Object.assign(this, { event, router, webRtcServer, store, limits });
    this.peers = new Map();
  }

  get cameras() {
    return [...this.peers.values()].filter((p) => p.role === 'camera' && p.producers.has('video'));
  }

  get viewers() {
    return [...this.peers.values()].filter((p) => p.role === 'viewer');
  }

  broadcast(event, data) {
    for (const peer of this.peers.values()) peer.send(event, data);
  }

  audienceChanged() {
    const cameras = this.cameras.length;
    const viewers = this.viewers;
    this.event.peakCameras = Math.max(this.event.peakCameras, cameras);
    this.event.peakViewers = Math.max(this.event.peakViewers, viewers.length);
    if (cameras > 1) for (const v of viewers) this.store.viewer(this.event, v.session).hadChoice = true;
    this.broadcast('audience', { viewers: viewers.length });
  }

  join(socket, { role, key, session, name, pos, near } = {}) {
    if (this.event.endedAt) throw new Error('Este evento ya terminó');
    if (!['viewer', 'camera', 'host'].includes(role)) throw new Error('Rol no válido');
    if (typeof session !== 'string' || !/^[\w-]{16,64}$/.test(session)) throw new Error('Sesión no válida');
    if (role === 'camera' && !sameKey(key, this.event.camKey)) throw new Error('El enlace de cámara no es válido');
    if (role === 'host' && !sameKey(key, this.event.hostKey)) throw new Error('El enlace del organizador no es válido');
    if (role === 'camera' && this.event.banned.includes(session)) throw new Error('El organizador retiró esta cámara');

        // Un teléfono que reconecta reemplaza a su conexión anterior, aún sin vencer.
    for (const old of this.peers.values()) {
      if (old.session === session && old.role === role) {
        this.leave(old);
        old.socket.close(4000, 'Reemplazada');
      }
    }
    const count = [...this.peers.values()].filter((p) => p.role === role).length;
    if (role === 'camera' && count >= this.limits.cameras) throw new Error('El evento ya tiene el máximo de cámaras');
    if (role === 'viewer' && count >= this.limits.viewers) throw new Error('El evento está lleno');

    const peer = new Peer(socket, role, session, cleanText(name, 30) || `Cámara ${count + 1}`);
    if (role === 'camera') peer.pos = pos ? parseSpot(pos) : freeSpot(near, this.cameras.map((c) => c.pos));
    this.peers.set(peer.id, peer);
    if (role === 'viewer') this.store.viewer(this.event, session);
    this.audienceChanged();
    return peer;
  }

  snapshot(peer) {
    return {
      you: peer.id,
      rtpCapabilities: this.router.rtpCapabilities,
      cameras: this.cameras.map(describe),
      comments: this.event.comments,
      viewers: this.viewers.length,
    };
  }

  leave(peer) {
    if (!this.peers.delete(peer.id)) return;
    for (const transport of peer.transports.values()) transport.close();
    if (peer.role === 'viewer') this.store.viewer(this.event, peer.session).ms += Date.now() - peer.joinedAt;
    if (peer.role === 'camera') this.broadcast('cameraLeft', { id: peer.id });
    this.audienceChanged();
  }

  close(reason) {
    this.broadcast('ended', { reason });
    for (const peer of [...this.peers.values()]) {
      this.leave(peer);
      peer.socket.close(4001, 'Evento terminado');
    }
    this.router.close();
  }

  async handle(peer, method, data = {}) {
    const action = actions[method];
    if (!action) throw new Error('Método desconocido');
    if (action.role && action.role !== peer.role) throw new Error('No permitido');
    return action.run(this, peer, data);
  }
}

const actions = {
  createTransport: {
    async run(room, peer) {
      if (peer.transports.size) throw new Error('El transporte ya existe');
      const transport = await room.router.createWebRtcTransport({
        webRtcServer: room.webRtcServer,
        initialAvailableOutgoingBitrate: 1_000_000,
      });
      // Pudo irse, o pedir otro, mientras se creaba.
      if (!room.peers.has(peer.id) || peer.transports.size) {
        transport.close();
        throw new Error('Conexión cerrada');
      }
      peer.transports.set(transport.id, transport);
      if (peer.role === 'camera') await transport.setMaxIncomingBitrate(3_000_000);
      const { id, iceParameters, iceCandidates, dtlsParameters } = transport;
      return { id, iceParameters, iceCandidates, dtlsParameters };
    },
  },

  connectTransport: {
    async run(room, peer, { id, dtlsParameters }) {
      const transport = peer.transports.get(id);
      if (!transport) throw new Error('Transporte desconocido');
      await transport.connect({ dtlsParameters });
    },
  },

  produce: {
    role: 'camera',
    async run(room, peer, { transportId, kind, rtpParameters }) {
      const transport = peer.transports.get(transportId);
      if (!transport) throw new Error('Transporte desconocido');
      if (peer.producers.has(kind)) throw new Error('Ya estás transmitiendo');
      const producer = await transport.produce({ kind, rtpParameters });
      if (peer.producers.has(kind)) {
        producer.close();
        throw new Error('Ya estás transmitiendo');
      }
      peer.producers.set(kind, producer);
      // El cliente publica primero el audio: al anunciar el video, la cámara está completa.
      if (kind === 'video') {
        room.broadcast('cameraJoined', describe(peer));
        room.audienceChanged();
      }
      return { id: producer.id };
    },
  },

  // Entrega el video de una cámara (en miniatura) y su audio (en pausa).
  watch: {
    async run(room, peer, { cameraId, rtpCapabilities }) {
      if (peer.role === 'camera') throw new Error('No permitido');
      const camera = room.peers.get(cameraId);
      const transport = [...peer.transports.values()][0];
      if (!transport || camera?.role !== 'camera') throw new Error('La cámara ya no está');
      if ([...peer.consumers.values()].some((c) => c.cameraId === cameraId)) throw new Error('Ya la estás viendo');
      const result = [];
      for (const producer of camera.producers.values()) {
        if (!room.router.canConsume({ producerId: producer.id, rtpCapabilities })) continue;
        const consumer = await transport.consume({
          producerId: producer.id,
          rtpCapabilities,
          paused: true,
          ...(producer.kind === 'video' && { preferredLayers: LOW }),
        });
        const entry = { consumer, cameraId, ready: false };
        peer.consumers.set(consumer.id, entry);
        const forget = () => peer.consumers.delete(consumer.id);
        consumer.on('producerclose', forget);
        consumer.on('transportclose', forget);
        const { id, producerId, kind, rtpParameters } = consumer;
        result.push({ id, producerId, kind, rtpParameters });
      }
      return result;
    },
  },

  // El navegador ya preparó la recepción: empieza a enviar.
  ready: {
    async run(room, peer, { cameraId }) {
      for (const entry of peer.consumers.values()) {
        if (entry.cameraId !== cameraId) continue;
        entry.ready = true;
        await peer.tune(entry);
      }
    },
  },

  // La cámara principal va en alta; sus vecinas, en media y con sonido para el
  // fundido; el resto, en miniatura. Solo cuenta como cambio cuando se detiene.
  setMain: {
    async run(room, peer, { cameraId, nearby, settled, manual }) {
      if (peer.role === 'camera') throw new Error('No permitido');
      if (room.peers.get(cameraId)?.role !== 'camera') throw new Error('La cámara ya no está');
      if (settled === true) {
        if (manual === true && peer.role === 'viewer' && peer.restId !== cameraId) {
          room.store.viewer(room.event, peer.session).switches++;
        }
        peer.restId = cameraId;
      }
      peer.mainId = cameraId;
      peer.nearby = new Set(Array.isArray(nearby) ? nearby.slice(0, 4) : []);
      await Promise.all([...peer.consumers.values()].map((entry) => peer.tune(entry)));
    },
  },

  // Cada cámara informa su retraso; los espectadores lo usan para igualarlas.
  reportDelay: {
    role: 'camera',
    async run(room, peer, { ms }) {
      if (!Number.isFinite(ms) || ms < 0) throw new Error('Retraso no válido');
      peer.delay = Math.round(Math.min(ms, 1000));
      room.broadcast('cameraDelay', { id: peer.id, delay: peer.delay });
    },
  },

  // El teléfono cambió de lado.
  place: {
    role: 'camera',
    async run(room, peer, { pos }) {
      peer.pos = parseSpot(pos);
      room.broadcast('cameraMoved', { id: peer.id, pos: peer.pos });
    },
  },

  moveCamera: {
    role: 'host',
    async run(room, peer, { id, pos }) {
      const camera = room.peers.get(id);
      if (camera?.role !== 'camera') throw new Error('La cámara ya no está');
      camera.pos = parseSpot(pos);
      room.broadcast('cameraMoved', { id, pos: camera.pos, byHost: true });
    },
  },

  comment: {
    async run(room, peer, { author, text }) {
      if (Date.now() - peer.lastComment < 1000) throw new Error('Espera un segundo entre comentarios');
      const comment = room.store.addComment(room.event, author, text);
      peer.lastComment = Date.now();
      room.broadcast('comment', comment);
    },
  },

  deleteComment: {
    role: 'host',
    async run(room, peer, { id }) {
      room.event.comments = room.event.comments.filter((c) => c.id !== id);
      room.broadcast('commentDeleted', { id });
    },
  },

  removeCamera: {
    role: 'host',
    async run(room, peer, { id }) {
      const camera = room.peers.get(id);
      if (camera?.role !== 'camera') throw new Error('La cámara ya no está');
      room.event.banned.push(camera.session);
      camera.send('removed', {});
      room.leave(camera);
      camera.socket.close(4002, 'Retirada');
      room.store.save();
    },
  },

  endEvent: {
    role: 'host',
    async run(room) {
      room.event.endedAt = Date.now();
      room.close('El organizador terminó el evento');
      room.store.save();
    },
  },
};
