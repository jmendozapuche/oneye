// Recorrido completo con navegadores reales y cámaras simuladas.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { start } from '../server/index.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const options = { rtcPort: 45002, announcedAddress: '127.0.0.1', dataFile: join(mkdtempSync(join(tmpdir(), 'oneye-')), 'events.json') };
const shots = process.env.SHOTS;
let app, base, browser;
const errors = [];

before(async () => {
  app = await start({ ...options, port: 0 });
  base = `http://localhost:${app.port}`;
  browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
});
after(async () => { await browser?.close(); await app?.stop(); });

async function open(path, viewport = { width: 1280, height: 860 }) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  // Escucha lo que la página manda a los altavoces.
  await page.addInitScript(() => {
    const { connect } = AudioNode.prototype;
    const probes = [];
    AudioNode.prototype.connect = function (target, ...rest) {
      if (target instanceof AudioDestinationNode) {
        const probe = this.context.createAnalyser();
        probes.push(probe);
        connect.call(this, probe);
      }
      return connect.call(this, target, ...rest);
    };
    window.heard = () => probes.some((probe) => {
      const data = new Uint8Array(probe.fftSize);
      probe.getByteTimeDomainData(data);
      return data.some((v) => Math.abs(v - 128) > 5);
    });
  });
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(base + path);
  return page;
}
const phone = { width: 390, height: 844 };

async function camera(url, name, [x, y]) {
  const page = await open(url, phone);
  await page.getByLabel('Nombre de tu cámara').fill(name);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Transmitir en vivo' }).click();
  await page.getByText('Primero toca el plano').waitFor();
  const plan = page.locator('.plan svg');
  const { width } = await plan.boundingBox();
  const at = (v) => ((v + 1.15) / 2.3) * width;
  await plan.click({ position: { x: at(x), y: at(y) } });
  await page.getByRole('button', { name: 'Transmitir en vivo' }).click();
  await page.getByText('Estás en vivo').waitFor();
  return page;
}

/** Espera a que lleguen fotogramas nuevos de verdad, no solo a que exista el elemento. */
async function playing(page, selector) {
  await page.waitForFunction((s) => {
    const v = document.querySelector(s);
    return v?.videoWidth > 0 && v.getVideoPlaybackQuality().totalVideoFrames > 5;
  }, selector);
  const frames = () => page.$eval(selector, (v) => v.currentTime);
  const first = await frames();
  await page.waitForFunction(([s, t]) => document.querySelector(s).currentTime > t + 0.3, [selector, first]);
}

test('crear, transmitir, mirar, cambiar, comentar, moderar y terminar', async () => {
  const host = await open('/nuevo');
  await host.getByLabel('Nombre').fill('Final del torneo de barrio');
  await host.getByLabel('Lugar (opcional)').fill('Cancha Los Pinos');
  await host.getByRole('button', { name: 'Crear evento' }).click();
  await host.waitForURL(/panel#/);
  const camUrl = (await host.getByLabel('Para las cámaras').inputValue()).replace(base, '');
  const viewUrl = (await host.getByLabel('Para el público').inputValue()).replace(base, '');

  const viewer = await open(viewUrl);
  await viewer.getByText('Todavía no hay cámaras').waitFor();

  const north = await camera(camUrl, 'Tribuna norte', [0.3, 0.9]);
  await playing(viewer, '.stage video.main');
  const bench = await camera(camUrl, 'Banca', [-0.7, 0.6]);
  await playing(viewer, '.tile:nth-child(2) video');

  await viewer.getByRole('button', { name: 'Ver Banca' }).click();
  await viewer.waitForFunction(() => document.querySelector('.main-name').textContent === 'Banca');
  await playing(viewer, '.stage video.main');
  // La principal sube a alta resolución; la vecina queda en media.
  await viewer.waitForFunction(() => document.querySelector('.stage video.main').videoWidth >= 640
    && document.querySelector('.tile:nth-child(1) video').videoWidth < document.querySelector('.stage video.main').videoWidth);

  await viewer.getByRole('button', { name: 'Activar sonido' }).click();
  // Debe salir sonido real de la cámara elegida.
  await viewer.waitForFunction(() => window.heard?.());

  await viewer.getByLabel('Tu nombre').fill('Ana');
  await viewer.getByLabel('Comentario', { exact: true }).fill('<b>¡Golazo!</b>');
  await viewer.getByRole('button', { name: 'Enviar' }).click();
  await host.locator('.comments li', { hasText: '<b>¡Golazo!</b>' }).waitFor();
  await host.getByText('100 % (1 de 1)').waitFor();

  // Girar la cámara no corta la transmisión.
  await bench.getByRole('button', { name: 'Girar cámara' }).click();
  await playing(viewer, '.stage video.main');

  if (shots) {
    await playing(host, '.stage video.main');
    await viewer.screenshot({ path: `${shots}/espectador.png` });
    await host.screenshot({ path: `${shots}/panel.png`, fullPage: true });
    await north.screenshot({ path: `${shots}/camara.png` });
    const mobile = await open(viewUrl, phone);
    await playing(mobile, '.stage video.main');
    await mobile.screenshot({ path: `${shots}/movil.png`, fullPage: true });
    await mobile.context().close();
    const home = await open('/', phone);
    await home.locator('.events li').waitFor();
    await home.screenshot({ path: `${shots}/inicio.png` });
    await home.context().close();
  }

  await host.getByRole('button', { name: 'Borrar' }).click();
  await viewer.locator('.comments li').waitFor({ state: 'detached' });

  // Un teléfono cercano: con zoom se llega a él, y arrastrando se gira.
  const pitch = await camera(camUrl, 'Cancha', [-0.2, 0.3]);
  await playing(viewer, '.tile:nth-child(3) video');
  const main = (name) => viewer.waitForFunction((n) => document.querySelector('.main-name').textContent === n, name);
  await main('Banca'); // que entre otra cámara no mueve a quien mira
  const box = await viewer.locator('.screen').boundingBox();
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  await viewer.mouse.move(cx, cy);
  await viewer.mouse.wheel(0, -300);
  if (shots) await viewer.screenshot({ path: `${shots}/zoom.png` });
  await viewer.mouse.wheel(0, -500);
  await main('Cancha');
  await playing(viewer, '.stage video.main');
  await viewer.mouse.wheel(0, 2000);
  await main('Banca');
  await viewer.mouse.down();
  await viewer.mouse.move(cx - box.width * 0.32, cy, { steps: 6 });
  const mixed = await viewer.$$eval('.screen video', (all) => all.filter((v) => v.style.opacity > 0.05).length);
  assert.equal(mixed, 2, 'a mitad de giro se funden dos cámaras');
  if (shots) await viewer.screenshot({ path: `${shots}/giro.png` });
  await viewer.mouse.move(cx - box.width * 0.6, cy, { steps: 6 });
  await viewer.mouse.up();
  await main('Tribuna norte');
  // Ya quieto, en alta: la calidad sigue a quien mira.
  await viewer.waitForFunction(() => document.querySelector('.stage video.main').videoWidth >= 640);

  // El organizador corrige un lugar y el teléfono lo recuerda.
  await host.locator('.plan').scrollIntoViewIfNeeded();
  const dot = await host.locator('.cam', { hasText: 'Cancha' }).locator('circle').boundingBox();
  await host.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  await host.mouse.down();
  await host.mouse.move(dot.x + 60, dot.y + 60, { steps: 4 });
  await host.mouse.up();
  const spot = () => viewer.locator('.cam', { hasText: 'Cancha' }).getAttribute('transform');
  await viewer.waitForFunction(() => ![...document.querySelectorAll('.cam')].some((c) => /translate\(-0\.2/.test(c.getAttribute('transform'))));
  const fixed = await spot();

  // Reinicio del servidor: los enlaces sirven y todos vuelven solos.
  const { port } = app;
  await app.stop();
  await viewer.getByText('Se cortó la conexión').waitFor();
  app = await start({ ...options, port });
  await viewer.getByRole('button', { name: 'Ver Banca' }).waitFor();
  await viewer.getByRole('button', { name: 'Ver Tribuna norte' }).waitFor();
  await viewer.locator('.main-name', { hasText: 'Tribuna norte' }).waitFor(); // conserva el ángulo elegido
  await viewer.getByRole('button', { name: 'Ver Cancha' }).waitFor();
  assert.equal(await spot(), fixed);
  await viewer.getByRole('button', { name: 'Ver Banca' }).click();
  await main('Banca');
  await pitch.getByRole('button', { name: 'Dejar de transmitir' }).click();
  await viewer.getByRole('button', { name: 'Ver Cancha' }).waitFor({ state: 'detached' });
  await playing(viewer, '.stage video.main');

  await host.locator('.tile', { hasText: 'Banca' }).getByRole('button', { name: 'Retirar' }).click();
  await bench.getByText('El organizador retiró tu cámara').waitFor();
  await viewer.getByRole('button', { name: 'Ver Banca' }).waitFor({ state: 'detached' });
  await main('Tribuna norte');
  await bench.getByRole('button', { name: 'Transmitir en vivo' }).click();
  await bench.getByText('El organizador retiró esta cámara').waitFor();

  await host.getByRole('button', { name: 'Terminar evento' }).click();
  await viewer.getByText('Este evento terminó').waitFor();
  await north.getByText('El organizador terminó el evento').waitFor();
  await host.reload();
  await host.getByText(shots ? '50 % (1 de 2)' : '100 % (1 de 1)').waitFor();
  assert.deepEqual(errors, []);
});
