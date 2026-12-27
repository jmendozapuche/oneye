// Eventos, comentarios y métricas. En memoria, con una copia en disco para que
// los QR ya impresos sigan sirviendo si el servidor se reinicia.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const DAY = 24 * 60 * 60 * 1000;
export const TOPICS = ['deporte', 'música', 'cultura', 'noticias', 'educación', 'otro'];

const id = (bytes) => randomBytes(bytes).toString('base64url');

export const cleanText = (value, max) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

export function sameKey(given, real) {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(real);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseLocation(location) {
  if (location == null) return null;
  const { lat, lng } = location;
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  // ~100 m: suficiente para "cerca de ti" sin señalar una puerta concreta.
  return { lat: Math.round(lat * 1000) / 1000, lng: Math.round(lng * 1000) / 1000 };
}

/** Lugar en el plano del evento: la acción en (0, 0) y los bordes en ±1. */
export function parseSpot(pos) {
  if (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.y)) throw new Error('Falta marcar el lugar en el plano');
  const side = (v) => Math.round(Math.min(1, Math.max(-1, v)) * 1000) / 1000;
  return { x: side(pos.x), y: side(pos.y) };
}

/** Sin brújula: el primer hueco libre alrededor de la acción. */
export function freeSpot(near, taken) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const clash = (deg) => taken.some(({ x, y }) => Math.cos(Math.atan2(y, x) - rad(deg)) > Math.cos(rad(20)));
  const angle = [90, 130, 50, 170, 10, 210, 330, 250, 290].find((deg) => !clash(deg)) ?? 90;
  const distance = near === true ? 0.35 : 0.9;
  return parseSpot({ x: Math.cos(rad(angle)) * distance, y: Math.sin(rad(angle)) * distance });
}

export class Store {
  constructor(file, { ttl = DAY, maxEvents = 500 } = {}) {
    this.file = file;
    this.ttl = ttl;
    this.maxEvents = maxEvents;
    this.events = new Map();
    try {
      for (const e of JSON.parse(readFileSync(file, 'utf8'))) this.events.set(e.id, e);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
    }
  }

  create(input = {}) {
    const name = cleanText(input.name, 80);
    if (!name) throw new Error('El evento necesita un nombre');
    if (this.events.size >= this.maxEvents) throw new Error('El servidor está lleno, intenta más tarde');
    const event = {
      id: id(6),
      camKey: id(9),
      hostKey: id(18),
      name,
      topic: TOPICS.includes(input.topic) ? input.topic : 'otro',
      place: cleanText(input.place, 80),
      location: parseLocation(input.location),
      createdAt: Date.now(),
      endedAt: null,
      comments: [],
      banned: [],
      viewers: {}, // sesión -> { ms, switches, hadChoice }
      peakViewers: 0,
      peakCameras: 0,
    };
    this.events.set(event.id, event);
    this.save();
    return event;
  }

  get(eventId) {
    return this.events.get(eventId);
  }

  addComment(event, author, text) {
    const comment = { id: id(6), author: cleanText(author, 30) || 'Anónimo', text: cleanText(text, 300), at: Date.now() };
    if (!comment.text) throw new Error('Comentario vacío');
    event.comments.push(comment);
    if (event.comments.length > 200) event.comments.shift();
    return comment;
  }

  viewer(event, session) {
    return (event.viewers[session] ??= { ms: 0, switches: 0, hadChoice: false });
  }

  stats(event) {
    const viewers = Object.values(event.viewers);
    // Solo cuentan quienes tuvieron 2+ cámaras: con una sola no hay nada que cambiar.
    const choosers = viewers.filter((v) => v.hadChoice);
    const switched = choosers.filter((v) => v.switches > 0).length;
    const sum = (list, key) => list.reduce((total, v) => total + v[key], 0);
    return {
      uniqueViewers: viewers.length,
      peakViewers: event.peakViewers,
      peakCameras: event.peakCameras,
      viewersWithChoice: choosers.length,
      viewersWhoSwitched: switched,
      switchRate: choosers.length ? switched / choosers.length : null,
      switchesPerViewer: choosers.length ? sum(choosers, 'switches') / choosers.length : null,
      avgMinutes: viewers.length ? sum(viewers, 'ms') / viewers.length / 60000 : null,
    };
  }

  /** Quita los eventos vencidos y devuelve sus ids. */
  prune(now = Date.now()) {
    const gone = [...this.events.values()].filter((e) => now - e.createdAt > this.ttl).map((e) => e.id);
    for (const eventId of gone) this.events.delete(eventId);
    return gone;
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify([...this.events.values()]), { mode: 0o600 });
    renameSync(`${this.file}.tmp`, this.file);
  }
}
