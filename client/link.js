// Conexión con la sala: señalización por WebSocket + medios por WebRTC.
// Si algo se cae, rehace todo desde cero; es más simple y fiable que remendar.
import { Device } from 'mediasoup-client';

const FINAL_CODES = [4000, 4001, 4002]; // reemplazada, terminado, retirada

function sessionId() {
  let id = localStorage.getItem('oneye.session');
  if (!id) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('oneye.session', id);
  }
  return id;
}

export class Link {
  /**
   * @param join  datos para entrar: { eventId, role, key, name }
   * @param on    { joined(snapshot), status(estado, detalle), [evento](datos) }
   */
  constructor(join, on) {
    this.join = join;
    this.on = on;
    this.attempt = 0;
    this.closed = false;
    this.open();
  }

  open() {
    this.on.status?.('connecting');
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.socket = socket;
    this.pending = new Map();
    this.nextId = 1;

    socket.onopen = async () => {
      try {
        const snapshot = await this.request('join', { ...this.join, session: sessionId() });
        this.device = new Device();
        await this.device.load({ routerRtpCapabilities: snapshot.rtpCapabilities });
        await this.on.joined(snapshot);
        if (this.socket !== socket || this.closed) return;
        this.attempt = 0;
        this.on.status?.('online');
      } catch (err) {
        if (this.socket !== socket || this.closed) return;
        if (err.fromServer) this.close('refused', err.message);
        else { console.warn(err); socket.close(); }
      }
    };
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.event) return this.on[message.event]?.(message.data);
      const waiting = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.ok) waiting?.done(message.data);
      else waiting?.fail(Object.assign(new Error(message.error), { fromServer: true }));
    };
    socket.onclose = ({ code }) => {
      for (const { fail } of this.pending.values()) fail(new Error('Se perdió la conexión'));
      this.pending.clear();
      this.transport?.close();
      this.transport = null;
      if (this.closed || this.socket !== socket) return;
      if (code === 4000) return this.close('refused', 'Abriste este evento en otra pestaña.');
      if (FINAL_CODES.includes(code)) return this.close('over');
      this.on.status?.('reconnecting');
      const wait = Math.min(8000, 500 * 2 ** this.attempt++);
      this.timer = setTimeout(() => this.open(), wait);
    };
  }

  request(method, data) {
    return new Promise((done, fail) => {
      if (this.socket.readyState !== 1) return fail(new Error('Sin conexión'));
      const id = this.nextId++;
      this.pending.set(id, { done, fail });
      this.socket.send(JSON.stringify({ id, method, data }));
    });
  }

  async createTransport(direction) {
    const params = await this.request('createTransport');
    const transport = direction === 'send'
      ? this.device.createSendTransport(params)
      : this.device.createRecvTransport(params);
    transport.on('connect', ({ dtlsParameters }, ok, fail) =>
      this.request('connectTransport', { id: transport.id, dtlsParameters }).then(ok, fail));
    if (direction === 'send') {
      transport.on('produce', ({ kind, rtpParameters }, ok, fail) =>
        this.request('produce', { transportId: transport.id, kind, rtpParameters }).then(ok, fail));
    }
    const socket = this.socket;
    let lost;
    transport.on('connectionstatechange', (state) => {
      clearTimeout(lost);
      // "disconnected" suele recuperarse solo; se le da un margen.
      if (state === 'failed') socket.close();
      if (state === 'disconnected') lost = setTimeout(() => socket.close(), 6000);
    });
    this.transport = transport;
    return transport;
  }

  close(status, detail) {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.transport?.close();
    this.socket.close();
    if (status) this.on.status?.(status, detail);
  }
}
