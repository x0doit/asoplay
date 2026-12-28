/*
 * Цепочка краёв кнопок (js/player/skip-chain.js): край администратора из панели — первым, выше своей разметки Kodik
 * озвучки, своих поправок зрителя и согласия двоих; запас у него, как у точных отметок (+ 1 с и − 1 с), а «Неточно?»
 * над ним нет. В кадре Kodik со своей разметкой опенинга нашей кнопки нет и с краем админа: её показывает Kodik.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserModule } = require('./player-harness.cjs');

const { chainEdges } = browserModule('js/player/skip-chain.js');
// Ответ собран в песочнице vm, у его объектов свой Object.prototype: сравниваем их копию из этого мира
const plain = value => JSON.parse(JSON.stringify(value));
const D = 1420;
const OWN = { opening: [80, 170], ending: [1300] };   // своя разметка Kodik озвучки (i)
const NONE = {};
const answer = (from, extra = {}) => ({ op: [90, 180], ed: 1330, from, fixes: true, mine: null, ...extra });
const edges = (from, own = NONE, kodikFrame = false) => chainEdges({ d: D, kodikFrame, own, foreign: NONE,
  answer: answer(from) });

test('the admin edges come first: above own Kodik marks, own fixes and two viewers, with the exact-mark margin', () => {
  const admin = chainEdges({ d: D, kodikFrame: false, own: OWN, foreign: NONE,
    answer: answer({ op: 'admin', ed: 'admin' }, { mine: { op_start: 95, op_end: 185, ed_start: 1340 } }) });
  assert.deepEqual(plain(admin.op), { at: 91, to: 179 });
  assert.equal(admin.ed.at, 1330);
  assert.deepEqual(plain(admin.raw), { op_start: 90, op_end: 180, ed_start: 1330 });
  // Тот же ответ от двоих: своя разметка Kodik и своя поправка — выше их, как было
  const people = chainEdges({ d: D, kodikFrame: false, own: OWN, foreign: NONE,
    answer: answer({ op: 'people', ed: 'people' }, { mine: { op_start: 95, op_end: 185, ed_start: 1340 } }) });
  assert.deepEqual(plain(people.op), { at: 81, to: 169 });
  assert.equal(people.ed.at, 1300);
  const mine = chainEdges({ d: D, kodikFrame: false, own: NONE, foreign: NONE,
    answer: answer({ op: 'people', ed: 'people' }, { mine: { op_start: 95, op_end: 185, ed_start: 1340 } }) });
  assert.deepEqual(plain([mine.op, mine.ed.at]), [{ at: 96, to: 184 }, 1340]);
});

test('no «Неточно?» over an admin edge; the other edge of the episode can still be fixed', () => {
  const both = edges({ op: 'admin', ed: 'admin' });
  assert.deepEqual(plain(both.fix), { op: false, ed: false });
  const opOnly = edges({ op: 'admin', ed: 'audio' });
  assert.deepEqual(plain(opOnly.fix), { op: false, ed: true });
  const audio = edges({ op: 'audio', ed: 'audio' });
  assert.deepEqual(plain([audio.op, audio.fix]), [{ at: 90, to: 180 }, { op: true, ed: true }]);
});

test('in the Kodik frame with its own opening our button stays hidden even with an admin edge', () => {
  const kodik = edges({ op: 'admin', ed: 'admin' }, OWN, true);
  assert.equal(kodik.op, null);
  assert.equal(kodik.ed.at, 1330);
});
