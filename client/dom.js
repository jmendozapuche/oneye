/** h('button.primary', { onclick }, 'texto', otroNodo). El texto nunca se interpreta como HTML. */
export function h(spec, props, ...children) {
  if (props == null || typeof props !== 'object' || props instanceof Node || Array.isArray(props)) {
    children.unshift(props);
    props = {};
  }
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag);
  if (classes.length) node.className = classes.join(' ');
  for (const [key, value] of Object.entries(props)) {
    if (value == null) continue;
    if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

export async function api(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...options.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? 'Algo falló en el servidor');
  return body;
}

export function locate() {
  return new Promise((done, fail) => {
    if (!navigator.geolocation) return fail(new Error('Este navegador no da la ubicación'));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => done({ lat: coords.latitude, lng: coords.longitude }),
      () => fail(new Error('No se pudo obtener la ubicación. Revisa el permiso del navegador.')),
      { timeout: 10_000, maximumAge: 300_000 },
    );
  });
}

export function distanceKm(a, b) {
  const rad = (deg) => (deg * Math.PI) / 180;
  const s = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(s));
}

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
