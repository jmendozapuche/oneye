import QRCode from 'qrcode';
import { api, distanceKm, h, locate, plural } from './dom.js';
import { watchRoom } from './watch.js';
import { cameraPage } from './camera.js';

const app = document.getElementById('app');
const TOPICS = ['deporte', 'música', 'cultura', 'noticias', 'educación', 'otro'];
const capital = (s) => s[0].toUpperCase() + s.slice(1);
const key = decodeURIComponent(location.hash.slice(1)); // tras #: nunca llega a los registros del servidor

function homePage() {
  let events = [];
  let here = null;
  let topic = '';
  const list = h('ul.events');
  const status = h('p.muted', { role: 'status' }, 'Cargando…');
  const filter = h('select', { 'aria-label': 'Tema', onchange: () => { topic = filter.value; render(); } },
    h('option', { value: '' }, 'Todos los temas'), TOPICS.map((t) => h('option', { value: t }, capital(t))));
  const near = h('button', {
    type: 'button',
    onclick: async () => {
      near.disabled = true;
      try { here = await locate(); render(); } catch (err) { status.textContent = err.message; }
      near.disabled = false;
    },
  }, 'Ordenar por cercanía');

  function render() {
    const shown = events
      .filter((e) => !topic || e.topic === topic)
      .map((e) => ({ ...e, km: here && e.location ? distanceKm(here, e.location) : null }))
      .sort((a, b) => (here ? (a.km ?? Infinity) - (b.km ?? Infinity) || 0 : 0)
        || b.cameras - a.cameras || b.viewers - a.viewers || b.createdAt - a.createdAt);
    status.textContent = shown.length ? '' : 'No hay eventos en vivo ahora mismo. Crea el primero.';
    list.replaceChildren(...shown.map((e) => h('li', h('a', { href: `/e/${e.id}` },
      h('b', e.name),
      h('span.muted', [capital(e.topic), e.place, e.km != null && (e.km < 1 ? 'a menos de 1 km' : `a ${Math.round(e.km)} km`)].filter(Boolean).join(', ')),
      h(e.cameras ? 'span.count.on' : 'span.count', plural(e.cameras, 'cámara', 'cámaras'))))));
  }
  async function load() {
    try { events = await api('/events'); render(); } catch { status.textContent = 'No se pudo cargar la lista. Reintentando…'; }
  }
  load();
  setInterval(load, 10_000);

  return h('main',
    h('section.hero', h('h1', 'Un evento, todas las miradas'),
      h('p', 'Quienes están ahí transmiten con su teléfono. Tú eliges desde qué cámara mirar.'),
      h('a.button.primary', { href: '/nuevo' }, 'Crear evento')),
    h('div.row.between', h('h2', 'En vivo ahora'), h('div.row', filter, near)), status, list);
}

function newPage() {
  let spot = null;
  const error = h('p.error', { role: 'alert' });
  const name = h('input', { required: true, maxLength: 80, placeholder: 'Ej.: Final del torneo de barrio' });
  const topic = h('select', TOPICS.map((t) => h('option', { value: t }, capital(t))));
  const place = h('input', { maxLength: 80, placeholder: 'Ej.: Cancha Los Pinos' });
  const front = h('input', { maxLength: 40, placeholder: 'Ej.: El escenario, el marcador' });
  const near = h('button', {
    type: 'button',
    onclick: async () => {
      near.disabled = true;
      try { spot = await locate(); near.textContent = 'Ubicación añadida'; } catch (err) { error.textContent = err.message; near.disabled = false; }
    },
  }, 'Usar mi ubicación');
  const submit = h('button.primary', 'Crear evento');
  return h('main.narrow', h('h1', 'Crear evento'),
    h('form.stack', {
      onsubmit: async (e) => {
        e.preventDefault();
        submit.disabled = true;
        try {
          const made = await api('/events', {
            method: 'POST',
            body: JSON.stringify({ name: name.value, topic: topic.value, place: place.value, front: front.value, location: spot }),
          });
          location.href = `/e/${made.id}/panel#${made.hostKey}`;
        } catch (err) { error.textContent = err.message; submit.disabled = false; }
      },
    },
    h('label', 'Nombre', name), h('label', 'Tema', topic), h('label', 'Lugar (opcional)', place),
    h('label', 'Punto de referencia (opcional)', front,
      h('span.muted', 'Algo que todos vean. Quedará arriba en el plano donde cada cámara marca su lugar. Si lo dejas vacío, será el norte.')),
    h('div', near, h('p.muted', 'Será pública, con precisión de unos 100 metros. Sirve para que te encuentren quienes están cerca.')),
    error, submit));
}

function banner(event) {
  const note = h('p.notice', { role: 'status', hidden: true });
  let ended = Boolean(event.endedAt);
  return {
    note,
    status(state, detail) {
      if (state === 'online') { note.hidden = true; return; }
      if (state === 'connecting') return;
      note.hidden = false;
      if (state === 'over') ended = true;
      note.textContent = state === 'reconnecting' ? 'Se cortó la conexión. Reconectando…' : detail ?? (ended ? 'Este evento terminó.' : 'Desconectado.');
    },
  };
}

function viewerPage(event) {
  const { note, status } = banner(event);
  const room = watchRoom({ event, role: 'viewer', onStatus: status });
  return h('main.wide', h('div.row.between', h('h1', event.name), h('p.muted', room.count)), note,
    h('div.split', room.player, h('div.side', room.plan, room.chat)));
}

function shareBox(title, hint, url, qr) {
  const copy = h('button', {
    type: 'button',
    onclick: async () => {
      try { await navigator.clipboard.writeText(url); copy.textContent = 'Copiado'; } catch { field.select(); copy.textContent = 'Cópialo a mano'; }
      setTimeout(() => { copy.textContent = 'Copiar'; }, 2000);
    },
  }, 'Copiar');
  const field = h('input', { readOnly: true, value: url, 'aria-label': title });
  const box = h('section.share', h('h2', title), h('p.muted', hint), h('div.row', field, copy));
  if (qr) {
    const canvas = h('canvas', { role: 'img', 'aria-label': 'Código QR para entrar como cámara' });
    QRCode.toCanvas(canvas, url, { width: 480, margin: 2 }).then(() => canvas.removeAttribute('style'));
    box.append(canvas);
  }
  return box;
}

async function hostPage(event) {
  const auth = { headers: { 'x-host-key': key } };
  const { camKey } = await api(`/events/${event.id}/host`, auth);
  const { note, status } = banner(event);
  const stats = h('dl.stats');
  const number = (n) => (n == null ? 'Sin datos' : n.toLocaleString('es', { maximumFractionDigits: 1 }));

  async function refresh() {
    try {
      const { stats: s } = await api(`/events/${event.id}/host`, auth);
      const rows = [
        ['Cambian de cámara', s.switchRate == null ? 'Sin datos' : `${Math.round(s.switchRate * 100)} % (${s.viewersWhoSwitched} de ${s.viewersWithChoice})`],
        ['Cambios por persona', number(s.switchesPerViewer)],
        ['Personas en total', number(s.uniqueViewers)],
        ['Máximo a la vez', number(s.peakViewers)],
        ['Máximo de cámaras', number(s.peakCameras)],
        ['Minutos por persona', number(s.avgMinutes)],
      ];
      stats.replaceChildren(...rows.map(([k, v]) => h('div', h('dt', k), h('dd', v))));
    } catch { /* se reintenta en la próxima vuelta */ }
  }
  refresh();
  setInterval(refresh, 5000);

  const results = h('section', h('h2', 'Resultados'), h('p.muted', 'Los minutos se suman cuando cada persona sale.'), stats);
  if (event.endedAt) return h('main', h('h1', event.name), h('p.notice', 'Este evento terminó.'), results);

  const room = watchRoom({ event, role: 'host', key, onStatus: status });
  const end = h('button.danger', {
    type: 'button',
    onclick: () => confirm('¿Terminar el evento para todos? No se puede deshacer.')
      && room.link.request('endEvent').catch(() => {}).then(refresh),
  }, 'Terminar evento');
  return h('main.wide',
    h('div.row.between', h('h1', event.name), h('div.row', h('span.muted', room.count), end)), note,
    h('p.muted', 'Guarda la dirección de esta página: es la única forma de volver al panel. No la compartas.'),
    h('div.split',
      h('div', room.player, results),
      h('div.side', shareBox('Para las cámaras', 'Quien escanee este código podrá transmitir.', `${location.origin}/e/${event.id}/camara#${camKey}`, true),
        room.plan,
        shareBox('Para el público', 'Con este enlace solo se puede mirar y comentar.', `${location.origin}/e/${event.id}`),
        room.chat)));
}

async function route() {
  const [, section, id, page] = location.pathname.split('/');
  if (section === 'nuevo') return newPage();
  if (section !== 'e') return homePage();
  const event = await api(`/events/${encodeURIComponent(id)}`);
  document.title = `${event.name} | OnEYE`;
  if (page === 'panel') return hostPage(event);
  if (event.endedAt) return h('main.narrow', h('h1', event.name), h('p.notice', 'Este evento terminó.'), h('a', { href: '/' }, 'Ver otros eventos'));
  return page === 'camara' ? cameraPage(event, key) : viewerPage(event);
}

route()
  .catch((err) => h('main.narrow', h('h1', 'No se pudo abrir'), h('p', err.message), h('a', { href: '/' }, 'Ir al inicio')))
  .then((page) => app.replaceChildren(page));
