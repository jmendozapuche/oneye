// Plano del evento visto desde arriba: la acción al centro y las cámaras alrededor.
import { h } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...children) => {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
};
const side = (v) => Math.min(1, Math.max(-1, v));

/**
 * @param front   qué hay arriba en el plano
 * @param onPlace (pos) al tocar el plano, para marcar el lugar propio
 * @param onMove  (id, pos) al arrastrar una cámara
 * @param onPick  (id) al tocar una cámara
 */
export function createPlan({ front, label, onPlace, onMove, onPick }) {
  const dots = s('g');
  const eye = s('path', { class: 'eye' });
  const svg = s('svg', { viewBox: '-1.15 -1.15 2.3 2.3', role: 'group', 'aria-label': label, class: onPlace || onMove ? 'editable' : '' },
    s('rect', { x: -1.12, y: -1.12, width: 2.24, height: 2.24, rx: 0.08, class: 'ground' }),
    s('circle', { r: 0.2, class: 'action' }),
    s('text', { y: 0.03 }, 'Acción'),
    s('text', { y: -1.01, class: 'front' }, `▲ ${front}`),
    eye, dots);
  const items = new Map(); // id -> { node, pos }

  const spotOf = (e) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    return { x: side(p.x), y: side(p.y) };
  };
  const place = (node, { x, y }) => node.setAttribute('transform', `translate(${x} ${y})`);

  if (onPlace) {
    let down = false;
    const put = (e) => onPlace(spotOf(e));
    svg.addEventListener('pointerdown', (e) => { down = true; svg.setPointerCapture(e.pointerId); put(e); });
    svg.addEventListener('pointermove', (e) => down && put(e));
    for (const type of ['pointerup', 'pointercancel']) svg.addEventListener(type, () => { down = false; });
    // Con teclado: flechas para mover la marca.
    svg.setAttribute('tabindex', 0);
    svg.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, -0.1], ArrowDown: [0, 0.1] }[e.key];
      if (!step) return;
      e.preventDefault();
      const { x, y } = items.get('me')?.pos ?? { x: 0, y: 0.8 };
      onPlace({ x: side(x + step[0]), y: side(y + step[1]) });
    });
  }

  function set(id, pos, name) {
    let item = items.get(id);
    if (!item) {
      const node = s('g', { class: 'cam' }, s('circle', { r: 0.075 }), s('text', { y: 0.17 }, name));
      item = { node, pos, dragging: false };
      items.set(id, item);
      dots.append(node);
      let moved = false;
      if (onMove) {
        node.addEventListener('pointerdown', (e) => { item.dragging = true; moved = false; node.setPointerCapture(e.pointerId); });
        node.addEventListener('pointermove', (e) => { if (item.dragging) { moved = true; item.pos = spotOf(e); place(node, item.pos); } });
        node.addEventListener('pointerup', () => { item.dragging = false; if (moved) onMove(id, item.pos); });
        node.addEventListener('pointercancel', () => { item.dragging = false; });
      }
      if (onPick) node.addEventListener('click', () => !moved && onPick(id));
    }
    if (item.dragging) return;
    item.pos = pos;
    place(item.node, pos);
  }

  return {
    node: h('div.plan', svg),
    set,
    remove(id) { items.get(id)?.node.remove(); items.delete(id); },
    /** Resalta la cámara activa y dibuja desde dónde se está mirando. */
    look(id, pos) {
      for (const [key, { node }] of items) node.classList.toggle('on', key === id);
      if (!pos) return eye.removeAttribute('d');
      const angle = Math.atan2(-pos.y, -pos.x);
      const edge = (turn) => `${pos.x + 0.7 * Math.cos(angle + turn)} ${pos.y + 0.7 * Math.sin(angle + turn)}`;
      eye.setAttribute('d', `M${pos.x} ${pos.y}L${edge(-0.35)}L${edge(0.35)}Z`);
    },
  };
}
