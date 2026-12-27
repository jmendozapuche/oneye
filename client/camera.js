// Modo reportero: el teléfono transmite al evento.
import { Link } from './link.js';
import { spotFrom, startCompass, turnBetween } from './compass.js';
import { h } from './dom.js';

const LAYERS = [
  { scaleResolutionDownBy: 4, maxBitrate: 100_000, scalabilityMode: 'L1T3' },
  { scaleResolutionDownBy: 2, maxBitrate: 400_000, scalabilityMode: 'L1T3' },
  { scaleResolutionDownBy: 1, maxBitrate: 1_500_000, scalabilityMode: 'L1T3' },
];

function cameraError(err) {
  if (!navigator.mediaDevices) return 'Abre esta página con https para usar la cámara.';
  if (err.name === 'NotAllowedError') return 'Falta el permiso de cámara y micrófono. Actívalo en el navegador y vuelve a intentar.';
  if (err.name === 'NotFoundError') return 'No se encontró una cámara o un micrófono.';
  if (err.name === 'NotReadableError') return 'Otra app está usando la cámara. Ciérrala y vuelve a intentar.';
  return err.message;
}

export function cameraPage(event, key) {
  let stream = null;
  let link = null;
  let facing = 'environment';
  let producers = {};
  let wakeLock = null;
  let compass = null;
  let near = false;
  let placed = null; // rumbo con el que se ubicó
  let corrected = false; // el organizador fijó el lugar a mano
  let ending = null;
  let me = null;
  let timers = [];

  const preview = h('video', { autoplay: true, playsInline: true, muted: true });
  const status = h('p.status', { role: 'status' }, '');
  const name = h('input', { maxLength: 30, placeholder: 'Tu nombre', 'aria-label': 'Tu nombre', value: localStorage.getItem('oneye.camera') ?? '' });
  const flip = h('button', { type: 'button', onclick: flipCamera }, 'Girar');
  const mute = h('button', { type: 'button', onclick: toggleMute }, 'Silenciar');
  const controls = h('div.row.live-controls', flip, mute, h('button.danger', { type: 'button', onclick: () => stop('') }, 'Terminar'));
  const stage = h('div.stage.self', { hidden: true }, preview, h('span.onair', 'EN VIVO'), controls);
  const start = [['Cerca', true], ['Lejos', false]].map(([text, isNear]) =>
    h('button.primary', { type: 'button', onclick: () => begin(isNear) }, text));
  const form = h('div.stack', name,
    h('div', h('h2', '¿Qué tan cerca estás de la acción?'), h('div.choice', start)),
    h('p.muted', 'Al tocar empiezas a transmitir: quien tenga el enlace te verá y oirá.'));

  const openCamera = (audio) => navigator.mediaDevices.getUserMedia({
    audio,
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
  });

  /** Rumbo de la cámara en uso; la frontal mira al revés que la trasera. */
  function heading() {
    const value = compass?.read();
    return value == null ? null : value + (facing === 'user' ? Math.PI : 0);
  }

  async function begin(isNear) {
    near = isNear;
    for (const button of start) button.disabled = true;
    status.textContent = 'Abriendo la cámara…';
    compass = startCompass();
    try {
      stream = await openCamera(true);
    } catch (err) {
      return stop(cameraError(err));
    }
    localStorage.setItem('oneye.camera', name.value);
    preview.srcObject = stream;
    watchTrack();
    form.hidden = true;
    stage.hidden = false;
    keepAwake();
    placed = heading();
    corrected = false;
    link = new Link({ eventId: event.id, role: 'camera', key, name: name.value, near, pos: placed == null ? null : spotFrom(placed, near) }, {
      async joined(snapshot) {
        me = snapshot.you;
        const transport = await link.createTransport('send');
        // stopTracks: false, para poder reusar la cámara al reconectar.
        const [audio] = stream.getAudioTracks();
        const [video] = stream.getVideoTracks();
        producers = {};
        producers.audio = await transport.produce({ track: audio, stopTracks: false, disableTrackOnPause: false, zeroRtpOnPause: false });
        producers.video = await transport.produce({ track: video, stopTracks: false, encodings: LAYERS, codecOptions: { videoGoogleStartBitrate: 600 } });
        watchPlace();
      },
      status(state, detail) {
        stage.classList.toggle('live', state === 'online');
        if (state === 'connecting') status.textContent = 'Conectando…';
        if (state === 'online') status.textContent = '';
        if (state === 'reconnecting') status.textContent = 'Se cortó la señal. Reconectando…';
        if (state === 'refused') stop(detail);
        if (state === 'over') stop(ending ?? 'El evento terminó.');
      },
      // El servidor eligió el lugar, o el organizador lo corrigió: se recuerda por si hay que reconectar.
      cameraJoined({ id, pos }) { if (id === me) link.join.pos = pos; },
      cameraMoved({ id, pos, byHost }) {
        if (id !== me) return;
        link.join.pos = pos;
        if (byHost) corrected = true;
      },
      removed() { ending = 'El organizador retiró tu cámara.'; },
      ended({ reason }) { ending = reason; },
    });
  }

  function watchPlace() {
    timers.forEach(clearInterval);
    const request = (method, data) => link?.request(method, data).catch(() => {});
    // Si la persona se cambia de lado, su lugar la sigue. Un paneo breve no cuenta.
    let turned = 0;
    const follow = () => {
      const now = heading();
      if (now == null || corrected) return;
      const moved = placed == null || turnBetween(now, placed) > 0.5;
      turned = moved ? turned + 1 : 0;
      if (turned < (placed == null ? 1 : 3)) return;
      turned = 0;
      placed = now;
      request('place', { pos: spotFrom(now, near) });
    };
    // Cuánto tarda este teléfono en llegar al servidor: la mitad de la ida y vuelta.
    let sent = -100;
    const measure = async () => {
      if (!link?.transport) return;
      const stats = [...(await link.transport.getStats()).values()];
      const seconds = stats.find((s) => s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null)?.currentRoundTripTime;
      const ms = (seconds * 1000) / 2;
      // Solo cambios que se noten: cada aviso reajusta a todos los espectadores.
      if (!(Math.abs(ms - sent) > 25)) return;
      sent = ms;
      request('reportDelay', { ms });
    };
    timers = [setInterval(follow, 1500), setInterval(() => measure().catch(() => {}), 3000)];
  }

  function watchTrack() {
    stream.getVideoTracks()[0].onended = () => stop('La cámara se cerró.');
  }

  async function flipCamera() {
    flip.disabled = true;
    const [old] = stream.getVideoTracks();
    // Muchos teléfonos no abren la segunda cámara hasta soltar la primera.
    old.onended = null;
    old.stop();
    stream.removeTrack(old);
    facing = facing === 'environment' ? 'user' : 'environment';
    try {
      let next;
      try { next = await openCamera(false); } catch {
        facing = facing === 'environment' ? 'user' : 'environment';
        next = await openCamera(false);
      }
      const [track] = next.getVideoTracks();
      if (!stream) return track.stop(); // paró mientras giraba
      stream.addTrack(track);
      preview.srcObject = stream;
      watchTrack();
      if (producers.video && !producers.video.closed) await producers.video.replaceTrack({ track });
    } catch (err) {
      stop(cameraError(err));
    } finally {
      flip.disabled = false;
    }
  }

  function toggleMute() {
    const [track] = stream.getAudioTracks();
    track.enabled = !track.enabled;
    mute.textContent = track.enabled ? 'Silenciar' : 'Activar micrófono';
  }

  async function keepAwake() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* batería baja: no es grave */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (stream && document.visibilityState === 'visible') keepAwake();
  });

  function stop(message) {
    timers.forEach(clearInterval);
    compass?.stop();
    compass = null;
    link?.close();
    link = null;
    stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    stream = null;
    wakeLock?.release().catch(() => {});
    wakeLock = null;
    ending = null;
    preview.srcObject = null;
    stage.classList.remove('live');
    stage.hidden = true;
    form.hidden = false;
    for (const button of start) button.disabled = false;
    mute.textContent = 'Silenciar';
    status.textContent = message;
  }

  return h('main.narrow', h('h1', event.name), stage, status, form);
}
