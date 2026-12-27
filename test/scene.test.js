import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildScene, limitAngle, neighbours, rest, sample, viewOf } from '../client/scene.js';

const cam = (id, degrees, distance) => ({
  id,
  pos: { x: Math.cos((degrees * Math.PI) / 180) * distance, y: Math.sin((degrees * Math.PI) / 180) * distance },
});
const arc = [cam('1', 20, 0.9), cam('2', 60, 0.9), cam('3', 90, 0.9), cam('4', 150, 0.9)];
const withNear = [...arc, cam('A', 70, 0.35), cam('B', 110, 0.35)];
const at = (scene, id) => { const v = viewOf(scene, id); return sample(scene, v.angle, v.zoom); };

test('en cada cámara se ve solo esa, completa y centrada', () => {
  for (const list of [arc, withNear, [cam('x', 200, 0.5)]]) {
    const scene = buildScene(list);
    for (const { id } of list) {
      const { videos, main } = at(scene, id);
      assert.equal(main, id);
      const visible = videos.filter((v) => v.alpha > 0.01);
      assert.equal(visible.length, 1, id);
      assert.ok(Math.abs(visible[0].size - 1) < 0.01 && Math.abs(visible[0].x) < 0.01);
    }
  }
});

test('el recorrido es continuo: ningún video aparece ni salta de golpe', () => {
  for (const list of [arc, withNear, [cam('n', 0, 0.9), cam('e', 90, 0.9), cam('s', 180, 0.9), cam('o', 270, 0.9)]]) {
    const scene = buildScene(list);
    for (const zoom of [1, 1.8, 2.6, 4]) {
      let before = null;
      for (let a = 0; a <= (scene.closed ? 8 : scene.max); a += 0.002) {
        const now = Object.fromEntries(sample(scene, a, zoom).videos.map((v) => [v.id, v]));
        for (const id of Object.keys({ ...now, ...before })) {
          if (before) assert.ok(Math.abs((now[id]?.weight ?? 0) - (before[id]?.weight ?? 0)) < 0.2, `${id} en ${a}`);
        }
        before = now;
      }
    }
  }
});

test('los pesos suman 1, así el sonido no sube ni baja', () => {
  const scene = buildScene(withNear);
  for (let a = 0; a < scene.max; a += 0.05) {
    for (const zoom of [1, 1.5, 2, 3, 5]) {
      const total = sample(scene, a, zoom).videos.reduce((n, v) => n + v.weight, 0);
      assert.ok(Math.abs(total - 1) < 0.02, String(total));
    }
  }
});

test('el zoom lleva a la cámara cercana; sin cercanas solo amplía', () => {
  const scene = buildScene(withNear);
  const { angle } = viewOf(scene, '2');
  assert.equal(sample(scene, angle, 1).main, '2');
  assert.equal(sample(scene, angle, 4).main, 'A');
  // Aunque la cercana esté en otro lado, el zoom llega a ella.
  assert.equal(sample(scene, viewOf(scene, '4').angle, 4).main, 'B');
  const plain = buildScene(arc);
  const zoomed = sample(plain, viewOf(plain, '2').angle, 4);
  assert.equal(zoomed.main, '2');
  assert.equal(zoomed.videos[0].size, 4);
});

test('no se cruza un hueco grande, pero un círculo completo da la vuelta', () => {
  const open = buildScene(arc);
  assert.equal(limitAngle(open, -5), 0);
  const ring = buildScene([cam('n', 0, 1), cam('e', 90, 1), cam('s', 180, 1), cam('o', 270, 1)]);
  assert.equal(limitAngle(ring, -5), -5);
  const last = viewOf(ring, ring.far.cams.at(-1).id, 0.1);
  assert.ok(last.angle < 0 && last.angle > -2, 'va por el camino corto');
});

test('al soltar reposa en una cámara y no a medio zoom', () => {
  const scene = buildScene(withNear);
  for (let a = 0; a <= scene.max; a += 0.05) {
    for (const zoom of [1, 1.3, 1.6, 2, 3, 5]) {
      const r = rest(scene, a, zoom);
      const { main, blend } = sample(scene, r.angle, r.zoom);
      assert.equal(main, r.id);
      assert.ok(blend < 0.005 || blend > 0.99, `${a} ${zoom} ${blend}`);
    }
  }
});

test('dos teléfonos en el mismo sitio siguen siendo alcanzables', () => {
  const scene = buildScene([cam('a', 90, 0.5), cam('b', 90, 0.5), cam('c', 90, 0.5)]);
  for (const id of ['a', 'b', 'c']) assert.equal(at(scene, id).main, id);
  assert.ok(neighbours(scene, 'b', viewOf(scene, 'b').angle).length === 2);
});
