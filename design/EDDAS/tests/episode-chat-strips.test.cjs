/*
 * Чат серии, логика полосок (js/chat/strips-logic.js): обрезка текста полоски, дорожки и расписание по правилу
 * владельца — норма на минуту по «Нравится», не больше новых за 10 с, ожидание дорожки до 3 с, перемотка без залпа,
 * пауза замораживает. Модуль берёт firstAfter из js/chat/logic.js, поэтому грузится по file:-адресу (Node сам
 * узнаёт в нём модуль ES), а не data:-адресом, как logic.js в episode-chat.test.cjs.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');

// logic — как в episode-chat.test.cjs, чтобы перенесённые проверки остались какими были
const logic = import(pathToFileURL(join(__dirname, '../js/chat/strips-logic.js')).href);
const root = (id, moment, likes = 0, date = id) => ({ id, moment, likes_count: likes, date, text: `#${id}` });
// Прогнать время видео от a до b шагом step; вернуть id, которые хоть раз были на экране
function run(sched, a, b, step = 0.25) {
  const seen = new Set();
  for (let t = a; t <= b + 1e-9; t += step) for (const s of sched.tick(Number(t.toFixed(3)))) seen.add(s.id);
  return seen;
}

test('a long strip is cut at a word boundary without trailing punctuation; short text stays whole', async () => {
  const { cutStrip } = await logic;
  assert.deepEqual(cutStrip('  Вот   это поворот! ', 80), ['Вот это поворот!', false]);
  const long = 'Лучшая сцена серии, пересматриваю второй раз. Как они показали воспоминания Химмеля — через мелочи';
  const [text, cut] = cutStrip(long, 80);
  assert.equal(cut, true);
  assert.ok(Array.from(text).length <= 80);
  assert.ok(long.startsWith(text));
  assert.match(text, /[^\s.,;:!?…—-]$/u);
  assert.equal(cutStrip('😀'.repeat(50), 40)[0], '😀'.repeat(40), 'emoji are not split in half');
});

test('lanes fit between the camera button and the player controls, capped at 4 or 2', async () => {
  const { lanesFor } = await logic;
  assert.equal(lanesFor(450, 39, 4), 4);
  assert.equal(lanesFor(197, 32, 2), 2);
  assert.equal(lanesFor(150, 39, 4), 1);
});

test('a strip appears when the video passes its minute and lives 6 seconds of video time', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.setRoots([root(1, 10), root(2, 11)]);
  s.tick(9);
  assert.deepEqual(s.tick(10.2).map(x => [x.id, x.lane]), [[1, 0]]);
  assert.deepEqual(s.tick(11.1).map(x => [x.id, x.lane]), [[1, 0], [2, 1]]);
  for (const t of [12, 13, 14, 15]) s.tick(t);
  assert.deepEqual(s.tick(16.3).map(x => x.id), [2]);
  assert.deepEqual(s.tick(16.3).map(x => x.id), [2], 'a paused video keeps its strips');
  assert.deepEqual(s.tick(17.2).map(x => x.id), []);
});

test('a busy minute keeps only its most liked comments (phone: 6), ties go to the earlier one', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.configure({ phone: true, lanes: 2 });
  // Десять комментариев за минуту, по одному в 5 секунд: дорожки и норма за 10 с их не режут
  const roots = Array.from({ length: 10 }, (_, i) => root(i + 1, i * 5 + 1, [9, 1, 8, 2, 7, 3, 6, 4, 5, 5][i], i));
  s.setRoots(roots);
  const seen = run(s, 0, 59);
  assert.deepEqual([...seen].sort((a, b) => a - b), [1, 3, 5, 7, 9, 10].sort((a, b) => a - b));
});

test('no more than 4 new strips in 10 seconds; a strip waits for a lane at most 3 seconds', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.setRoots([1, 2, 3, 4, 5, 6].map(id => root(id, 5)));
  const seen = run(s, 4, 20);
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4]);
  const two = new StripScheduler();
  two.configure({ phone: false, lanes: 2 });
  two.setRoots([1, 2, 3].map(id => root(id, 5)));
  assert.deepEqual([...run(two, 4, 20)].sort(), [1, 2], 'the third never got a free lane within 3 s');
});

test('when strips compete for lanes, the most liked go first', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.setRoots([[1, 2], [2, 54], [3, 0], [4, 41], [5, 33], [6, 20]].map(([id, likes]) => root(id, 5, likes)));
  assert.deepEqual([...run(s, 4, 20)].sort((a, b) => a - b), [2, 4, 5, 6]);
});

test('two lanes for four strips at once: the most liked get them, the rest give up after 3 s', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.configure({ phone: false, lanes: 2 });
  // Четыре корневых в одну секунду: _pick берёт все (норма — 4 за 10 с), дорожки две — кому они, решает очередь
  s.setRoots([[1, 1], [2, 9], [3, 3], [4, 7]].map(([id, likes]) => root(id, 5, likes)));
  assert.deepEqual([...run(s, 4, 20)].sort((a, b) => a - b), [2, 4]);
});

test('in a busy few seconds the four most liked win, even if a weaker one came a moment earlier', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.setRoots([[10, 756, 54], [11, 757, 41], [12, 757, 2], [13, 758, 33], [14, 759, 0], [15, 760, 20], [16, 760, 1]]
    .map(([id, moment, likes]) => root(id, moment, likes)));
  assert.deepEqual([...run(s, 754, 775)].sort((a, b) => a - b), [10, 11, 13, 15]);
});

test('after a seek strips start from the new place, the skipped part does not burst', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.setRoots([root(1, 50), root(2, 100), root(3, 101)]);
  s.tick(10);
  assert.deepEqual(s.tick(100.4).map(x => x.id), [2], 'the comment at the landing point is already the new place');
  assert.deepEqual(s.tick(101.2).map(x => x.id), [2, 3]);
  assert.equal(run(s, 101.2, 110).has(1), false);
});

test('a seek forward past the jump limit starts anew, though a skipped comment could still wait', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  // 10 → 13.6: прыжок больше seekJump (2.5 с); комментарий на 11 — раньше точки приземления больше чем на 2 с, но ещё
  // в сроке ожидания (3 с): без нового места он бы встал в очередь и показался
  s.setRoots([root(1, 11)]);
  s.tick(10);
  assert.deepEqual(s.tick(13.6).map(x => x.id), []);
  assert.deepEqual([...run(s, 13.6, 20)], [], 'nothing at all on the screen up to 0:20');
});

test('after a seek back whatever lies ahead of the new place waits for its minute again, as in chat replays', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.setRoots([root(1, 20), root(2, 30)]);
  assert.deepEqual([...run(s, 15, 36)].sort(), [1, 2]);
  assert.deepEqual(s.tick(18).map(x => x.id), [], 'back to 0:18 — nothing yet');
  assert.deepEqual([...run(s, 18, 36)].sort(), [1, 2], 'both again at their minutes');
});

test('a seek right onto a comment — its ▶ button or Kodik\'s whole seconds — shows that comment', async () => {
  const { StripScheduler } = await logic;
  const button = new StripScheduler();
  button.setRoots([root(1, 275)]);
  run(button, 270, 300);
  assert.deepEqual(button.tick(275).map(x => x.id), [1], 'its ▶ 4:35 lands exactly on it');
  const kodik = new StripScheduler();
  kodik.setRoots([root(1, 21)]);
  run(kodik, 15, 30);
  assert.deepEqual(kodik.tick(22).map(x => x.id), [1], 'Kodik reports the next whole second after the seek');
});

test('a live comment at the current minute is queued at once, even if its minute has just passed', async () => {
  const { StripScheduler } = await logic;
  const s = new StripScheduler();
  s.setRoots([]);
  s.tick(30);
  s.push(root(7, 29), 30);
  assert.deepEqual(s.tick(30.3).map(x => x.id), [7]);
});
