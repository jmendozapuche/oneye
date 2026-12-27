// Muro de cámaras: una principal y las demás en miniatura. Lo usan espectador y organizador.
import { Link } from './link.js';
import { h, plural } from './dom.js';

export function watchRoom({ eventId, role, key, onStatus }) {
  const cameras = new Map(); // id -> { name, stream, tile, video }
  const isHost = role === 'host';
  let mainId = null;
  let sound = false;
  let chosen = null; // nombre de la cámara elegida a mano: su id cambia si reconecta
  let waiting = 'Conectando…';

  const main = h('video', { autoplay: true, playsInline: true, muted: true });
  const label = h('span.main-name', '');
  const empty = h('p.stage-empty', 'Conectando…');
  const soundButton = h('button.sound', { type: 'button', onclick: () => setSound(!sound) }, 'Activar sonido');
  const stage = h('div.stage', main, empty, h('div.stage-bar', label, soundButton));
  const wall = h('div.wall', { role: 'group', 'aria-label': 'Cámaras' });
  const count = h('span', '');
  const comments = h('ol.comments', { 'aria-live': 'polite' });
  const error = h('p.error', { role: 'alert' });

  function setSound(on) {
    sound = on;
    main.muted = !on;
    soundButton.textContent = on ? 'Silenciar' : 'Activar sonido';
    main.play().catch(() => {});
  }

  function render() {
    const current = cameras.get(mainId);
    stage.classList.toggle('live', Boolean(current));
    label.textContent = current?.name ?? '';
    empty.textContent = waiting;
    for (const [id, camera] of cameras) camera.tile.querySelector('.pick').setAttribute('aria-pressed', id === mainId);
  }

  function show(id, manual) {
    mainId = id;
    const camera = cameras.get(id);
    if (manual) chosen = camera.name;
    main.srcObject = camera?.stream ?? null;
    if (camera) {
      main.play().catch(() => {});
      link.request('setMain', { cameraId: id, manual }).catch(() => {});
    }
    render();
  }

  async function add({ id, name }) {
    if (cameras.has(id)) return;
    const stream = new MediaStream();
    const video = h('video', { autoplay: true, playsInline: true, muted: true, srcObject: stream });
    const tile = h('div.tile',
      h('button.pick', { type: 'button', 'aria-label': `Ver ${name}`, onclick: () => id !== mainId && show(id, true) }, video, h('span', name)),
      isHost && h('button.remove', {
        type: 'button',
        onclick: () => confirm(`¿Retirar la cámara "${name}"? No podrá volver a entrar.`)
          && link.request('removeCamera', { id }).catch(fail),
      }, 'Retirar'));
    cameras.set(id, { name, stream, tile, video });
    wall.append(tile);
    if (!cameras.has(mainId) || name === chosen) show(id, false);
    else render();

    try {
      const { transport } = link;
      const offers = await link.request('watch', { cameraId: id, rtpCapabilities: link.device.rtpCapabilities });
      for (const offer of offers) {
        const consumer = await transport.consume(offer);
        stream.addTrack(consumer.track);
      }
      await link.request('ready', { cameraId: id });
      video.play().catch(() => {});
      if (mainId === id) main.play().catch(() => {});
    } catch (err) {
      // Si la cámara se fue mientras tanto, "cameraLeft" ya la quitó o la quitará.
      console.warn(err);
    }
  }

  function remove(id) {
    const camera = cameras.get(id);
    if (!camera) return;
    camera.video.srcObject = null;
    camera.tile.remove();
    cameras.delete(id);
    if (id === mainId) show(cameras.keys().next().value ?? null, false);
  }

  function addComment({ id, author, text }) {
    const nearEnd = comments.scrollHeight - comments.scrollTop - comments.clientHeight < 60;
    comments.append(h('li', { id: `c-${id}` },
      h('b', author), ' ', text,
      isHost && h('button.link', { type: 'button', onclick: () => link.request('deleteComment', { id }).catch(fail) }, 'Borrar')));
    if (nearEnd) comments.scrollTop = comments.scrollHeight;
  }

  function fail(err) {
    error.textContent = err.message;
    setTimeout(() => { error.textContent = ''; }, 4000);
  }

  const author = h('input', { placeholder: 'Tu nombre', maxLength: 30, value: localStorage.getItem('oneye.name') ?? '', 'aria-label': 'Tu nombre' });
  const text = h('input', { placeholder: 'Escribe un comentario', maxLength: 300, required: true, 'aria-label': 'Comentario' });
  const form = h('form.say', {
    onsubmit: async (e) => {
      e.preventDefault();
      localStorage.setItem('oneye.name', author.value);
      try {
        await link.request('comment', { author: author.value, text: text.value });
        text.value = '';
      } catch (err) { fail(err); }
    },
  }, author, text, h('button', 'Enviar'));

  const link = new Link({ eventId, role, key }, {
    async joined(snapshot) {
      for (const id of [...cameras.keys()]) remove(id);
      comments.replaceChildren();
      snapshot.comments.forEach(addComment);
      count.textContent = plural(snapshot.viewers, 'persona mirando', 'personas mirando');
      await link.createTransport('recv');
      waiting = 'Todavía no hay cámaras. En cuanto alguien transmita, lo verás aquí.';
      render();
      // Las que lleguen desde ahora entran por "cameraJoined"; add() ignora repetidas.
      const { cameras: now } = snapshot;
      now.forEach(add);
      early.splice(0).forEach(add);
    },
    status(status, detail) {
      if (status !== 'online' && status !== 'connecting') {
        waiting = status === 'reconnecting' ? 'Reconectando…' : 'La transmisión terminó.';
        for (const id of [...cameras.keys()]) remove(id);
        render();
      }
      onStatus(status, detail);
    },
    cameraJoined: (camera) => (link.transport ? add(camera) : early.push(camera)),
    cameraLeft: ({ id }) => {
      const at = early.findIndex((c) => c.id === id);
      if (at >= 0) early.splice(at, 1);
      remove(id);
    },
    audience: ({ viewers }) => { count.textContent = plural(viewers, 'persona mirando', 'personas mirando'); },
    comment: addComment,
    commentDeleted: ({ id }) => document.getElementById(`c-${id}`)?.remove(),
  });
  const early = []; // cámaras anunciadas antes de tener el transporte listo

  return {
    link,
    count,
    player: h('div.player', stage, wall),
    chat: h('section.chat', h('h2', 'Comentarios'), comments, error, form),
  };
}
