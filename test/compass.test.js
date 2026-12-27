import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cameraHeading, spotFrom, turnBetween } from '../client/compass.js';

const near = (a, b) => assert.ok(turnBetween(a, b) < 0.01, `${a} ≠ ${b}`);

test('rumbo de la cámara con el teléfono en vertical y en horizontal', () => {
  near(cameraHeading({ alpha: 0, beta: 90, gamma: 0 }), 0); // norte
  near(cameraHeading({ alpha: 90, beta: 90, gamma: 0 }), -Math.PI / 2); // oeste
  near(cameraHeading({ alpha: 0, beta: 0, gamma: -90 }), Math.PI / 2); // acostado de lado: este
  assert.equal(cameraHeading({ alpha: 0, beta: 0, gamma: 0 }), null); // boca arriba
  assert.equal(cameraHeading({ alpha: null, beta: null, gamma: null }), null);
});

test('quien apunta al norte está al sur, abajo en el plano', () => {
  const far = spotFrom(0, false);
  assert.ok(Math.abs(far.x) < 0.01 && far.y === 0.9);
  assert.ok(spotFrom(Math.PI / 2, true).x < -0.3);
});
