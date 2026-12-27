// De qué lado de la acción está el teléfono, según hacia dónde apunta su cámara.
const rad = (deg) => (deg * Math.PI) / 180;

/** Rumbo de la cámara trasera en radianes (0 = norte, crece hacia el este), o null si apunta al suelo o al cielo. */
export function cameraHeading({ alpha, beta, gamma }) {
  if (![alpha, beta, gamma].every(Number.isFinite)) return null;
  const [a, b, g] = [rad(alpha), rad(beta), rad(gamma)];
  // La cámara trasera mira en sentido contrario al eje que sale de la pantalla.
  const east = -(Math.cos(a) * Math.sin(g) + Math.sin(a) * Math.sin(b) * Math.cos(g));
  const north = -(Math.sin(a) * Math.sin(g) - Math.cos(a) * Math.sin(b) * Math.cos(g));
  return Math.hypot(east, north) < 0.3 ? null : Math.atan2(east, north);
}

/** Quien apunta al norte está al sur de la acción. En el plano, el norte queda arriba. */
export const spotFrom = (heading, near) => {
  const distance = near ? 0.35 : 0.9;
  return { x: -Math.sin(heading) * distance, y: Math.cos(heading) * distance };
};

export const turnBetween = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));

/** Sigue el rumbo, suavizado. Debe llamarse desde un toque: iPhone pide permiso. */
export function startCompass() {
  let x = 0;
  let y = 0;
  const listen = (e) => {
    let heading = null;
    if (Number.isFinite(e.webkitCompassHeading)) heading = rad(e.webkitCompassHeading);
    else if (e.absolute) heading = cameraHeading(e);
    if (heading == null) return;
    x = x * 0.9 + Math.cos(heading) * 0.1;
    y = y * 0.9 + Math.sin(heading) * 0.1;
  };
  const type = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
  const ask = globalThis.DeviceOrientationEvent?.requestPermission;
  // Chrome puede contestar "prompt" y aun así dar lecturas: solo un "denied" es un no.
  const ready = ask ? ask.call(DeviceOrientationEvent).then((r) => r !== 'denied', () => true) : Promise.resolve(true);
  let stopped = false;
  ready.then((ok) => ok && !stopped && addEventListener(type, listen));
  return {
    read: () => (x || y ? Math.atan2(y, x) : null),
    stop() { stopped = true; removeEventListener(type, listen); },
  };
}
