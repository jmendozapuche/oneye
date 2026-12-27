// Geometría de la escena: dado el lugar de cada cámara, decide qué videos se ven
// y cómo se colocan para un giro (ángulo) y un zoom. Sin DOM, para poder probarla.
//
// Lugares en el plano: x hacia la derecha, y hacia abajo, la acción en (0, 0).
// Con esos ejes, un ángulo mayor equivale a moverse hacia la izquierda de quien mira.

const TAU = Math.PI * 2;
export const MAX_ZOOM = 5;
export const clamp = (v, min = 0, max = 1) => Math.min(max, Math.max(min, v));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const mod = (a) => ((a % TAU) + TAU) % TAU;
const apart = (a, b) => Math.abs(mod(a - b + Math.PI) - Math.PI);

function largestGap(angles) {
  const sorted = [...angles].sort((a, b) => a - b);
  let best = { size: -1, start: 0 };
  sorted.forEach((a, i) => {
    const next = i + 1 < sorted.length ? sorted[i + 1] : sorted[0] + TAU;
    if (next - a > best.size) best = { size: next - a, start: mod(next) };
  });
  return best;
}

// Un anillo se puede recorrer en círculo si no tiene un hueco demasiado grande.
const isClosed = (cams) => cams.length > 2 && largestGap(cams.map((c) => c.a)).size <= TAU * 0.42;

/** Entre qué dos cámaras del anillo cae el ángulo; si queda fuera, la del extremo más próximo. */
function locate(ring, angle) {
  const { cams, closed } = ring;
  const x = mod(angle);
  const at = cams.findLastIndex((c) => c.a <= x + 1e-9);
  const between = (from, to, gap, offset) => ({
    from, to, gap,
    // Zona quieta junto a cada cámara: ahí se ve un solo video, sin mezcla.
    t: ease(clamp((offset / gap - 0.12) / 0.76)),
  });
  if (at >= 0 && at < cams.length - 1) {
    const [from, to] = [cams[at], cams[at + 1]];
    return between(from, to, to.a - from.a, x - from.a);
  }
  const first = cams[0];
  const last = cams.at(-1);
  if (closed) return between(last, first, first.a + TAU - last.a, mod(x - last.a));
  const end = apart(x, first.a) < apart(x, last.a) ? first : last;
  return { from: end, to: end, gap: 0.6, t: 0 };
}

export function buildScene(list) {
  if (!list.length) return null;
  const polar = list.map(({ id, pos }) => ({
    id,
    a: mod(Math.atan2(pos.y, pos.x)),
    d: Math.max(0.08, Math.hypot(pos.x, pos.y)),
  }));
  // El giro empieza tras el hueco más grande, para no cruzarlo.
  const { start } = largestGap(polar.map((c) => c.a));
  for (const c of polar) {
    c.a = mod(c.a - start);
    if (c.a > TAU - 1e-6) c.a = 0;
  }
  polar.sort((a, b) => a.a - b.a || (a.id < b.id ? -1 : 1));
  // Dos teléfonos en la misma línea: se separan un poco para poder pasar de uno a otro.
  for (let i = 1; i < polar.length; i++) polar[i].a = Math.max(polar[i].a, polar[i - 1].a + 0.02);

  // "Cerca" y "lejos" se separan en el mayor salto de distancia, si es claro.
  const byDistance = [...polar].sort((a, b) => a.d - b.d);
  let split = 0;
  let jump = 1.5;
  for (let i = 1; i < byDistance.length; i++) {
    const ratio = byDistance[i].d / byDistance[i - 1].d;
    if (ratio >= jump) { jump = ratio; split = i; }
  }
  const nearIds = new Set(byDistance.slice(0, split).map((c) => c.id));
  const ring = (cams) => ({ cams, closed: isClosed(cams) });
  return {
    start,
    closed: isClosed(polar),
    max: polar.at(-1).a,
    far: ring(polar.filter((c) => !nearIds.has(c.id))),
    near: nearIds.size ? ring(polar.filter((c) => nearIds.has(c.id))) : null,
  };
}

export const limitAngle = (scene, angle) => (scene.closed ? angle : clamp(angle, 0, scene.max));

/** Qué se dibuja para ese giro y zoom (1 = sin zoom). */
export function sample(scene, angle, zoom) {
  const far = locate(scene.far, angle);
  let near = null;
  let ratio = 1;
  let blend = 0; // 0 = cámaras lejanas, 1 = cercanas
  if (scene.near) {
    near = locate(scene.near, angle);
    ratio = clamp(mix(far.from.d, far.to.d, far.t) / mix(near.from.d, near.to.d, near.t), 1.5, 4);
    const begin = Math.max(1.05, ratio * 0.55);
    blend = ease(clamp((zoom - begin) / (ratio - begin)));
  }
  const videos = [];
  // Dos vecinos: uno sale por un lado mientras el otro entra y se funde encima.
  const put = (cam, shift, size, alpha, weight, isNear) => {
    if (alpha > 0.004) videos.push({ id: cam.id, x: shift * size, size: size * (1 + 2.2 * Math.abs(shift)), alpha, weight, near: isNear });
  };
  if (blend < 0.996) {
    if (far.t < 0.996) put(far.from, 0.16 * far.t, zoom, 1, (1 - blend) * (1 - far.t), false);
    put(far.to, -0.16 * (1 - far.t), zoom, far.t, (1 - blend) * far.t, false);
  }
  if (blend > 0.004) {
    // A su tamaño real dentro de la escena: crece con el zoom hasta llenarla.
    if (near.t < 0.996) put(near.from, 0.16 * near.t, zoom / ratio, blend, blend * (1 - near.t), true);
    put(near.to, -0.16 * (1 - near.t), zoom / ratio, blend * near.t, blend * near.t, true);
  }
  const main = videos.reduce((a, b) => (b.weight > a.weight ? b : a)).id;
  return { videos, main, blend, ratio, gap: (blend > 0.5 ? near : far).gap };
}

const ringOf = (scene, id) => [scene.far, scene.near].find((r) => r?.cams.some((c) => c.id === id));

/** Giro y zoom para quedar de lleno en una cámara. */
export function viewOf(scene, id, from = 0) {
  const ring = ringOf(scene, id);
  if (!ring) return null;
  let { a } = ring.cams.find((c) => c.id === id);
  if (scene.closed) a = from + mod(a - from + Math.PI) - Math.PI; // por el camino corto
  return { angle: a, zoom: ring === scene.near ? sample(scene, a, 1).ratio : 1 };
}

/** Dónde reposar al soltar: la cámara más próxima del anillo que se está viendo. */
export function rest(scene, angle, zoom) {
  const { blend } = sample(scene, angle, zoom);
  const isNear = blend > 0.5;
  const { cams } = isNear ? scene.near : scene.far;
  const closest = cams.reduce((a, b) => (apart(b.a, angle) < apart(a.a, angle) ? b : a));
  const view = viewOf(scene, closest.id, angle);
  // El zoom elegido se respeta, salvo que haya quedado a medio camino entre lejos y cerca.
  const after = sample(scene, view.angle, zoom).blend;
  const settled = isNear ? after > 0.996 : after < 0.004;
  return { id: closest.id, angle: view.angle, zoom: settled ? zoom : view.zoom };
}

/** La cámara de al lado en pantalla: 1 = hacia la derecha, -1 = hacia la izquierda. */
export function nextTo(scene, id, side) {
  const { cams, closed } = ringOf(scene, id);
  const i = cams.findIndex((c) => c.id === id) - side;
  return (closed ? cams[(i + cams.length) % cams.length] : cams[i])?.id;
}

/** Cámaras que podrían verse enseguida: conviene tenerlas en buena calidad. */
export function neighbours(scene, id, angle) {
  const ring = ringOf(scene, id);
  if (!ring) return [];
  const { cams, closed } = ring;
  const i = cams.findIndex((c) => c.id === id);
  const beside = [i - 1, i + 1].map((n) => cams[closed ? (n + cams.length) % cams.length : n]?.id);
  const other = ring === scene.near ? scene.far : scene.near;
  if (other) {
    const spot = locate(other, angle);
    beside.push(spot.t > 0.5 ? spot.to.id : spot.from.id);
  }
  return [...new Set(beside)].filter((n) => n && n !== id);
}
