// Modo reportero: el teléfono transmite al evento.
import { Link } from './link.js';
import { createPlan } from './plan.js';
import { h } from './dom.js';

const LAYERS = [
  { scaleResolutionDownBy: 4, maxBitrate: 100_000, scalabilityMode: 'L1T3' },
  { scaleResolutionDownBy: 2, maxBitrate: 400_000, scalabilityMode: 'L1T3' },
  { scaleResolutionDownBy: 1, maxBitrate: 1_500_000, scalabilityMode: 'L1T3' },
];

function cameraError(err) {
  if (!navigator.mediaDevices) return 'El navegador solo da acceso a la cámara en páginas https.';
  if (err.name === 'NotAllowedError') return 'Falta el permiso de cámara y micrófono. Actívalo en el navegador y vuelve a intentar.';
  if (err.name === 'NotFoundError') return 'No se encontró una cámara o un micrófono en este dispositivo.';
  if (err.name === 'NotReadableError') return 'Otra app está usando la cámara. Ciérrala y vuelve a intentar.';
  return err.message;
}

export function cameraPage(event, key) {
  let stream = null;
  let link = null;
  let facing = 'environment';
  let producers = {};
  let wakeLock = null;
  let pos = null;
  let delayTimer = null;

  const plan = createPlan({ front: event.front, label: 'Marca tu lugar en el plano', onPlace: mark });
  function mark(next) {
    pos = next;
    plan.set('me', pos, 'Tú');
    plan.look('me', pos);
  }

  const preview = h('video', { autoplay: true, playsInline: true, muted: true });
  const status = h('p.status', { role: 'status' }, '');
  const name = h('input', { maxLength: 30, required: true, placeholder: 'Ej.: Tribuna norte', value: localStorage.getItem('oneye.camera') ?? '' });
  const flip = h('button', { type: 'button', onclick: flipCamera }, 'Girar cámara');
  const mute = h('button', { type: 'button', onclick: toggleMute }, 'Silenciar micrófono');
  const controls = h('div.row', { hidden: true }, flip, mute, h('button.danger', { type: 'button', onclick: () => stop('Dejaste de transmitir.') }, 'Dejar de transmitir'));
  const go = h('button.primary', 'Transmitir en vivo');
  const form = h('form.stack', { onsubmit: start },
    h('label', 'Nombre de tu cámara', name),
    h('div', h('b', 'Toca el plano donde estás'),
      h('p.muted', `La acción está en el centro y arriba queda: ${event.front}. Si estás más cerca, marca más cerca.`), plan.node),
    h('p.muted', 'Usa el teléfono en horizontal y apunta a la acción.'),
    h('label.check', h('input', { type: 'checkbox', required: true }),
      h('span', 'Entiendo que cualquiera con el enlace del evento verá y oirá lo que transmita, y tengo permiso para grabar aquí.')),
    go);
  const stage = h('div.stage.self', preview, h('span.onair', 'EN VIVO'));

  const openCamera = (audio) => navigator.mediaDevices.getUserMedia({
    audio,
    video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } },
  });

  async function start(e) {
    e.preventDefault();
    if (!pos) { status.textContent = 'Primero toca el plano para marcar dónde estás.'; plan.node.scrollIntoView({ block: 'center' }); return; }
    go.disabled = true;
    status.textContent = 'Abriendo la cámara…';
    try {
      stream = await openCamera(true);
    } catch (err) {
      status.textContent = cameraError(err);
      go.disabled = false;
      return;
    }
    localStorage.setItem('oneye.camera', name.value);
    preview.srcObject = stream;
    watchTrack();
    form.hidden = true;
    controls.hidden = false;
    keepAwake();
    link = new Link({ eventId: event.id, role: 'camera', key, name: name.value, pos }, {
      async joined(snapshot) {
        me = snapshot.you;
        const transport = await link.createTransport('send');
        // stopTracks: false, para poder reusar la cámara al reconectar.
        const [audio] = stream.getAudioTracks();
        const [video] = stream.getVideoTracks();
        producers = {};
        producers.audio = await transport.produce({ track: audio, stopTracks: false, disableTrackOnPause: false, zeroRtpOnPause: false });
        producers.video = await transport.produce({ track: video, stopTracks: false, encodings: LAYERS, codecOptions: { videoGoogleStartBitrate: 600 } });
        reportDelay();
      },
      status(state, detail) {
        stage.classList.toggle('live', state === 'online');
        if (state === 'connecting') status.textContent = 'Conectando…';
        if (state === 'online') status.textContent = 'Estás en vivo. Mantén esta pantalla abierta.';
        if (state === 'reconnecting') status.textContent = 'Se cortó la señal. Reconectando…';
        if (state === 'refused') stop(detail);
        if (state === 'over') stop(ending ?? 'El evento terminó.');
      },
      // El organizador corrigió el lugar: se recuerda por si hay que reconectar.
      cameraMoved({ id, pos: fixed }) { if (id === me) { mark(fixed); link.join.pos = fixed; } },
      removed() { ending = 'El organizador retiró tu cámara.'; },
      ended({ reason }) { ending = reason; },
    });
  }
  let ending = null;
  let me = null;

  /** Cuánto tarda este teléfono en llegar al servidor: la mitad de la ida y vuelta. */
  function reportDelay() {
    clearInterval(delayTimer);
    let sent = -100;
    const measure = async () => {
      if (!link?.transport) return;
      const stats = [...(await link.transport.getStats()).values()];
      const seconds = stats.find((s) => s.type === 'candidate-pair' && s.nominated && s.currentRoundTripTime != null)?.currentRoundTripTime;
      const ms = (seconds * 1000) / 2;
      // Solo cambios que se noten: cada aviso reajusta a todos los espectadores.
      if (!(Math.abs(ms - sent) > 25)) return;
      sent = ms;
      await link?.request('reportDelay', { ms });
    };
    delayTimer = setInterval(() => measure().catch(() => {}), 3000);
  }

  function watchTrack() {
    stream.getVideoTracks()[0].onended = () => stop('La cámara se cerró. Vuelve a transmitir para seguir.');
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
    mute.textContent = track.enabled ? 'Silenciar micrófono' : 'Activar micrófono';
  }

  async function keepAwake() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* batería baja: no es grave */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (stream && document.visibilityState === 'visible') keepAwake();
  });

  function stop(message) {
    clearInterval(delayTimer);
    link?.close();
    link = null;
    stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    stream = null;
    wakeLock?.release().catch(() => {});
    wakeLock = null;
    ending = null;
    preview.srcObject = null;
    stage.classList.remove('live');
    form.hidden = false;
    controls.hidden = true;
    go.disabled = false;
    mute.textContent = 'Silenciar micrófono';
    status.textContent = message;
  }

  return h('main.narrow', h('h1', event.name), h('p.muted', 'Tu teléfono será una de las cámaras del evento.'), stage, status, controls, form);
}
