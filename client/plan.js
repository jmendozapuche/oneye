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

/** onMove(id, pos): se arrastró una cámara. */
export function createPlan({ label, onMove }) {
  const dots = s('g');
  const eye = s('path', { class: 'eye' });
  const svg = s('svg', { viewBox: '-1.15 -1.15 2.3 2.3', role: 'group', 'aria-label': label },
    s('rect', { x: -1.12, y: -1.12, width: 2.24, height: 2.24, rx: 0.08, class: 'ground' }),
    s('circle', { r: 0.2, class: 'action' }),
    s('text', { y: 0.03 }, 'Acción'),
    s('text', { y: -1.01, class: 'front' }, 'Norte'),
    eye, dots);
  const items = new Map(); // id -> { node, pos }

  const spotOf = (e) => {
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    return { x: side(p.x), y: side(p.y) };
  };
  const place = (node, { x, y }) => node.setAttribute('transform', `translate(${x} ${y})`);

  function set(id, pos, name) {
    let item = items.get(id);
    if (!item) {
      const node = s('g', { class: 'cam' }, s('circle', { r: 0.075 }), s('text', { y: 0.17 }, name));
      item = { node, pos, dragging: false };
      items.set(id, item);
      dots.append(node);
      node.addEventListener('pointerdown', (e) => { item.dragging = true; node.setPointerCapture(e.pointerId); });
      node.addEventListener('pointermove', (e) => { if (item.dragging) { item.pos = spotOf(e); item.moved = true; place(node, item.pos); } });
      node.addEventListener('pointerup', () => { item.dragging = false; if (item.moved) onMove(id, item.pos); item.moved = false; });
      node.addEventListener('pointercancel', () => { item.dragging = false; });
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
