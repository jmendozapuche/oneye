// La escena: todas las cámaras en un solo lugar que se recorre girando y acercándose.
// Lo usan espectador y organizador.
import { Link } from './link.js';
import { createPlan } from './plan.js';
import { createMixer } from './sound.js';
import { MAX_ZOOM, buildScene, clamp, limitAngle, neighbours, nextTo, rest, sample, viewOf } from './scene.js';
import { h } from './dom.js';

// Margen de reproducción común a todas las cámaras. Quien llega antes espera un poco más.
const BASE_DELAY = 150;

export function watchRoom({ event, role, key, onStatus }) {
  const cameras = new Map(); // id -> { name, pos, delay, stream, tile, tileVideo, video, receivers }
  const isHost = role === 'host';
  const mixer = createMixer();
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let scene = null;
  let angle = 0;
  let zoom = 1;
  let mainId = null;
  let chosen = null; // nombre de la cámara elegida a mano: su id cambia si reconecta
  let wheelRest = null; // la rueda sigue girando
  let byHand = false; // hay una elección a mano aún sin contar
  let waiting = 'Conectando…';

  const screen = h('div.screen', { tabIndex: 0, role: 'group', 'aria-label': 'Escena. Flechas para girar, más y menos para acercar o alejar.' });
  const hint = h('p.hint', { hidden: true }, 'Desliza para girar. Pellizca para acercarte.');
  const label = h('span.main-name', '');
  const empty = h('p.stage-empty', waiting);
  const soundButton = h('button.sound', {
    type: 'button',
    onclick: () => { soundButton.textContent = mixer.toggle() ? 'Silenciar' : 'Activar sonido'; draw(); },
  }, 'Activar sonido');
  const stage = h('div.stage', screen, hint, empty, h('div.stage-bar', label, soundButton));
  const wall = h('div.wall', { role: 'group', 'aria-label': 'Cámaras' });
  const count = h('span', '');
  const comments = h('ol.comments', { 'aria-live': 'polite' });
  const error = h('p.error', { role: 'alert' });
  const plan = isHost ? createPlan({
    label: 'Plano de las cámaras',
    onMove: (id, pos) => link.request('moveCamera', { id, pos }).catch(fail),
  }) : null;

  // --- Dibujo ---

  let current = null;
  function draw() {
    for (const { video } of cameras.values()) video.shown = false;
    stage.classList.toggle('live', Boolean(scene));
    if (!scene) { empty.textContent = waiting; plan?.look(null); return; }
    current = sample(scene, angle, zoom);
    current.videos.forEach((v, order) => {
      const { video } = cameras.get(v.id);
      video.shown = true;
      video.style.cssText = `opacity:${v.alpha.toFixed(3)};z-index:${order + 1};`
        + `transform:translate(${(v.x * 100).toFixed(2)}%) scale(${v.size.toFixed(4)})`;
      // Mientras cabe dentro de la escena, sus bordes se difuminan.
      video.classList.toggle('inset', v.near && v.size < 0.98);
      video.classList.toggle('main', v.id === current.main);
    });
    for (const { video } of cameras.values()) {
      if (!video.shown) { video.style.cssText = 'opacity:0'; video.classList.remove('main', 'inset'); }
    }
    const { name } = cameras.get(current.main);
    label.textContent = zoom > 1.6 && current.blend < 0.5 ? `${name}, ampliada` : name;
    const spot = { x: 0, y: 0 };
    for (const v of current.videos) {
      spot.x += cameras.get(v.id).pos.x * v.weight;
      spot.y += cameras.get(v.id).pos.y * v.weight;
    }
    plan?.look(current.main, spot);
    for (const [id, { tile }] of cameras) tile.querySelector('.pick').setAttribute('aria-pressed', id === current.main);
    mixer.mix(current.videos);
    if (current.main !== mainId) tell({ settled: false });
  }

  /** Avisa al servidor qué se mira, para que mande esa cámara en alta. */
  function tell({ settled, manual = false }) {
    mainId = current.main;
    link.request('setMain', { cameraId: mainId, nearby: neighbours(scene, mainId, angle), settled, manual }).catch(() => {});
  }

  // --- Movimiento ---

  let flight = 0;
  function flyTo(to, { manual, instant } = {}) {
    cancelAnimationFrame(flight);
    // Se anota ya: si la escena cambia durante el trayecto, el destino se conserva.
    if (manual) { chosen = cameras.get(to.id).name; byHand = true; }
    const from = { angle, zoom };
    const arrive = () => {
      angle = scene.closed ? to.angle % (Math.PI * 2) : to.angle;
      zoom = to.zoom;
      draw();
      tell({ settled: true, manual: byHand });
      byHand = false;
    };
    if (instant || calm.matches) return arrive();
    // Más lejos, algo más de tiempo; siempre por debajo de un segundo.
    const far = Math.abs(to.angle - from.angle) / 2 + Math.abs(Math.log(to.zoom / from.zoom)) / 2;
    const time = clamp(250 + far * 500, 250, 950);
    let begin;
    const step = (now) => {
      begin ??= now;
      const t = Math.min(1, (now - begin) / time);
      if (t === 1) return arrive();
      const k = 1 - (1 - t) ** 3;
      angle = from.angle + (to.angle - from.angle) * k;
      zoom = from.zoom * (to.zoom / from.zoom) ** k;
      draw();
      flight = requestAnimationFrame(step);
    };
    flight = requestAnimationFrame(step);
  }

  function goTo(id, options) {
    const view = scene && viewOf(scene, id, angle);
    if (view) flyTo({ id, ...view }, options);
  }

  const settle = () => scene && flyTo(rest(scene, angle, zoom), { manual: true });

  /** Entró, salió o se movió una cámara: rehace la escena sin mover a quien mira. */
  function rebuild() {
    cancelAnimationFrame(flight);
    const before = scene;
    scene = buildScene([...cameras].map(([id, { pos }]) => ({ id, pos })));
    // El origen del giro cambia con las cámaras; se conserva la dirección real.
    if (scene && before) angle = limitAngle(scene, (angle + before.start - scene.start + Math.PI * 4) % (Math.PI * 2));
    hint.hidden = cameras.size < 2 || knowsGestures;
    if (!scene) { mainId = null; current = null; return draw(); }
    if (pointers.size || wheelRest) return draw(); // a mitad de un gesto: al soltar se acomoda
    const favourite = [...cameras].find(([, c]) => c.name === chosen)?.[0];
    const stay = favourite ?? (cameras.has(mainId) ? mainId : null);
    if (stay) {
      const view = viewOf(scene, stay, angle);
      // Si ya se estaba mirando esa cámara, se respeta el zoom elegido.
      const kept = sample(scene, view.angle, zoom);
      if (before && kept.main === stay && (kept.blend < 0.004 || kept.blend > 0.996)) view.zoom = zoom;
      flyTo({ id: stay, ...view }, { instant: stay === mainId || !before });
    }
    else flyTo(rest(scene, angle, before ? zoom : 1), { instant: true });
  }

  let knowsGestures = localStorage.getItem('oneye.gestures') === '1';
  /** La ayuda se muestra una sola vez, hasta el primer gesto. */
  function learned() {
    if (knowsGestures) return;
    knowsGestures = true;
    hint.hidden = true;
    localStorage.setItem('oneye.gestures', '1');
  }

  const pointers = new Map();
  const spread = () => { const [a, b] = [...pointers.values()]; return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)); };
  const setZoom = (value) => { zoom = clamp(value, 1, MAX_ZOOM); draw(); };
  screen.addEventListener('pointerdown', (e) => {
    if (!scene) return;
    cancelAnimationFrame(flight);
    screen.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  });
  screen.addEventListener('pointermove', (e) => {
    const last = pointers.get(e.pointerId);
    if (!last || !scene) return;
    const next = { x: e.clientX, y: e.clientY };
    learned();
    if (pointers.size === 2) {
      const was = spread();
      pointers.set(e.pointerId, next);
      setZoom((zoom * spread()) / was);
    } else if (pointers.size === 1) {
      pointers.set(e.pointerId, next);
      angle = limitAngle(scene, angle + ((next.x - last.x) / stage.clientWidth) * 1.6 * current.gap);
      draw();
    }
  });
  for (const type of ['pointerup', 'pointercancel']) {
    screen.addEventListener(type, (e) => { if (pointers.delete(e.pointerId) && !pointers.size) settle(); });
  }
  screen.addEventListener('wheel', (e) => {
    // Sin nada que alejar, la rueda sigue desplazando la página.
    if (!scene || (e.deltaY > 0 && zoom === 1)) return;
    e.preventDefault();
    learned();
    cancelAnimationFrame(flight);
    setZoom(zoom * Math.exp(-e.deltaY * 0.002));
    clearTimeout(wheelRest);
    wheelRest = setTimeout(() => { wheelRest = null; settle(); }, 250);
  }, { passive: false });
  screen.addEventListener('keydown', (e) => {
    const turn = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    const closer = { '+': 1, '-': -1 }[e.key];
    if (!scene || !(turn || closer)) return;
    e.preventDefault();
    learned();
    if (turn) goTo(nextTo(scene, mainId, turn), { manual: true });
    else { setZoom(zoom * 1.6 ** closer); settle(); }
  });

  // --- Cámaras ---

  const upright = (video) => video.videoHeight > video.videoWidth;
  const tallScreen = matchMedia('(orientation: portrait)');
  /** Con videos verticales en un teléfono vertical, la escena también lo es. */
  function shape() {
    const all = [...cameras.values()].map((c) => c.video);
    const tall = tallScreen.matches && all.length > 0 && all.filter(upright).length * 2 >= all.length;
    stage.classList.toggle('tall', tall);
    for (const video of all) video.classList.toggle('fill', upright(video) === tall);
  }
  tallScreen.addEventListener('change', shape);

  /** Iguala los retrasos: todas se muestran como la que más tarda en llegar. */
  function align() {
    const slowest = Math.max(0, ...[...cameras.values()].map((c) => c.delay));
    for (const { delay, receivers } of cameras.values()) {
      for (const receiver of receivers) {
        if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = BASE_DELAY + Math.min(500, slowest - delay);
      }
    }
  }

  async function add({ id, name, pos, delay }) {
    if (cameras.has(id)) return;
    const stream = new MediaStream();
    const player = () => h('video', { autoplay: true, playsInline: true, muted: true, srcObject: stream });
    const video = player();
    video.onresize = shape;
    const tileVideo = player();
    const tile = h('div.tile',
      h('button.pick', { type: 'button', 'aria-label': `Ver ${name}`, onclick: () => goTo(id, { manual: true }) }, tileVideo, h('span', name)),
      isHost && h('button.remove', {
        type: 'button',
        onclick: () => confirm(`¿Retirar la cámara "${name}"? No podrá volver a entrar.`)
          && link.request('removeCamera', { id }).catch(fail),
      }, 'Retirar'));
    const camera = { name, pos, delay, stream, tile, tileVideo, video, receivers: [] };
    cameras.set(id, camera);
    wall.append(tile);
    screen.append(video);
    plan?.set(id, pos, name);
    rebuild();

    try {
      const { transport } = link;
      const offers = await link.request('watch', { cameraId: id, rtpCapabilities: link.device.rtpCapabilities });
      for (const offer of offers) {
        const consumer = await transport.consume(offer);
        stream.addTrack(consumer.track);
        camera.receivers.push(consumer.rtpReceiver);
      }
      await link.request('ready', { cameraId: id });
      if (cameras.get(id) !== camera) return;
      mixer.add(id, stream);
      align();
      draw();
      for (const v of [video, tileVideo]) v.play().catch(() => {});
    } catch (err) {
      // Si la cámara se fue mientras tanto, "cameraLeft" ya la quitó o la quitará.
      console.warn(err);
    }
  }

  function drop(id) {
    const camera = cameras.get(id);
    if (!camera) return false;
    for (const v of [camera.video, camera.tileVideo]) { v.srcObject = null; v.remove(); }
    camera.tile.remove();
    plan?.remove(id);
    mixer.remove(id);
    return cameras.delete(id);
  }

  function clear() {
    for (const id of [...cameras.keys()]) drop(id);
    pointers.clear();
    rebuild();
  }

  // --- Comentarios ---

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
  author.hidden = Boolean(author.value);
  const text = h('input', { placeholder: 'Comenta', maxLength: 300, required: true, 'aria-label': 'Comentario' });
  const form = h('form.say', {
    onsubmit: async (e) => {
      e.preventDefault();
      localStorage.setItem('oneye.name', author.value);
      author.hidden = Boolean(author.value);
      try {
        await link.request('comment', { author: author.value, text: text.value });
        text.value = '';
      } catch (err) { fail(err); }
    },
  }, text, h('button', 'Enviar'), author);

  // --- Conexión ---

  const early = []; // cámaras anunciadas antes de tener el transporte listo
  const showCount = (n) => { count.textContent = `${n} mirando`; };
  const link = new Link({ eventId: event.id, role, key }, {
    async joined(snapshot) {
      clear();
      comments.replaceChildren();
      snapshot.comments.forEach(addComment);
      showCount(snapshot.viewers);
      await link.createTransport('recv');
      waiting = 'Esperando a la primera cámara';
      draw();
      // Las que lleguen desde ahora entran por "cameraJoined"; add() ignora repetidas.
      snapshot.cameras.forEach(add);
      early.splice(0).forEach(add);
    },
    status(status, detail) {
      if (status !== 'online' && status !== 'connecting') {
        waiting = status === 'reconnecting' ? 'Reconectando…' : 'La transmisión terminó.';
        early.length = 0;
        clear();
      }
      onStatus(status, detail);
    },
    cameraJoined: (camera) => (link.transport ? add(camera) : early.push(camera)),
    cameraLeft({ id }) {
      const at = early.findIndex((c) => c.id === id);
      if (at >= 0) early.splice(at, 1);
      if (drop(id)) { rebuild(); align(); }
    },
    cameraMoved({ id, pos }) {
      const camera = cameras.get(id);
      if (!camera) return;
      camera.pos = pos;
      plan?.set(id, pos);
      rebuild();
    },
    cameraDelay({ id, delay }) {
      const camera = cameras.get(id);
      if (camera) { camera.delay = delay; align(); }
    },
    audience: ({ viewers }) => showCount(viewers),
    comment: addComment,
    commentDeleted: ({ id }) => document.getElementById(`c-${id}`)?.remove(),
  });

  return {
    link,
    count,
    player: h('div.player', stage, wall),
    plan: plan?.node,
    chat: h('section.chat', comments, error, form),
  };
}
