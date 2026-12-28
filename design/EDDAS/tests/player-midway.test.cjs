/*
 * Переход к другому плееру посреди серии (js/player/midway.js, H2.1): вторая за 10 минут просьба нашего кадра
 * пересоздать его — переход с той же секунды, плееры с перемоткой первыми; перемотка нового кадра после frame-ready;
 * плашки «Переключили на «…» с m:ss» и ««…» — с начала (вы были на m:ss)»; зритель не хотел показ или некуда — нет;
 * скрытая вкладка — переход, когда зритель вернётся и видео так и не пошло; конец — «Не получилось продолжить с m:ss»
 * и «Повторить»; порядок кандидатов. Связка с js/player/frame-reload.js и destroy — player-midway-reload.test.cjs.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { harness, last } = require('./player-harness.cjs');
const { ALLOHA, CVH, midway, settle } = require('./player-fallback-stub.cjs');

test('seekKindOf: Kodik by its series path, our frame for CVH and VK, anything else null', () => {
  harness({}, { URL });
  const { seekKindOf } = last();
  assert.equal(seekKindOf('//kodikplayer.com/seria/1/abc/720p'), 'kodik');
  assert.equal(seekKindOf('https://kodikplayer.com/list?x=1'), null, 'not a series page');
  assert.equal(seekKindOf(CVH), 'frame');
  assert.equal(seekKindOf('https://yummyani.me/x/iframevk.html?id=video-1_2'), 'frame');
  assert.equal(seekKindOf('https://vk.com/video_ext.php?oid=-1&id=2'), 'frame');
  assert.equal(seekKindOf('https://m.vkvideo.ru/video_ext.php?oid=1&id=2'), 'frame');
  assert.equal(seekKindOf('https://video.sibnet.ru/shell.php?videoid=1'), null, 'Sibnet is being cut (ВЛ-47 а)');
  for (const other of [ALLOHA, 'https://player.aksor.tv/video/5', '', 'not a url', null]) {
    assert.equal(seekKindOf(other), null, String(other));
  }
});

test('the second request switches from the same second, players that seek first; seek after frame-ready, plate',
  async () => {
    const urls = { 'Озвучка B': ALLOHA, 'Озвучка C': CVH };
    const { p, log, loaded } = midway(['Озвучка A', 'Озвучка B', 'Озвучка C'], urls);
    assert.equal(p._midwaySwitch(600, true), true);
    await settle();
    assert.deepEqual(log.played, ['Озвучка C'], 'C seeks, so it goes before B');
    p._seekKind = 'frame';  // наш кадр сказал frame-ready с перемоткой
    p._midwayReady();
    assert.deepEqual(log.resumes, [[600, { play: true }]]);
    p._midwayReady();
    assert.equal(log.resumes.length, 1, 'once');
    await loaded();
    assert.deepEqual([log.notices, log.ms], [['Переключили на «C» с 10:00'], [3000]]);
    assert.equal(log.unavailable, 0);
  });

test('a player that cannot seek: the plate says from the start and where the viewer was, for 6 s', async () => {
  const { p, log, loaded } = midway(['Озвучка A', 'Озвучка B'], { 'Озвучка B': ALLOHA });
  assert.equal(p._midwaySwitch(3725, true), true);
  await settle();
  p._midwayReady();
  assert.deepEqual(log.resumes, [], 'nothing to seek with');
  await loaded();
  assert.deepEqual([log.played, log.notices, log.ms], [['Озвучка B'], ['«B» — с начала (вы были на 1:02:05)'], [6000]]);
});

test('no switch when the viewer paused or there is nowhere to go: the old way (reload or refusal) stays', async () => {
  const { p, log } = midway(['Озвучка A', 'Озвучка B']);
  assert.equal(p._midwaySwitch(600, false), false);
  const lone = midway(['Озвучка A']);
  last().state.backendSources = ['yummy_anime'];  // другого источника нет
  assert.equal(lone.p._midwaySwitch(600, true), false);
  last().state.backendSources = ['oldyummy', 'yummy_anime'];
  await settle();
  assert.deepEqual([log.played, lone.log.played, log.notices], [[], [], []]);
});

test('a hidden tab: no switch now; back on the tab — the switch, unless the video came back by itself', async () => {
  const doc = { visibilityState: 'hidden', handlers: [],
    addEventListener(type, fn) { if (type === 'visibilitychange') this.handlers.push(fn); }, removeEventListener() {} };
  const { p, log } = midway(['Озвучка A', 'Озвучка B'], {}, { globals: { document: doc } });
  assert.equal(p._midwaySwitch(600, true), false, 'the old way answers the frame now');
  assert.equal(doc.handlers.length, 1);
  doc.handlers[0]();  // всё ещё скрыта
  await settle();
  assert.deepEqual(log.played, []);
  doc.visibilityState = 'visible';
  doc.handlers[0]();
  await settle();
  assert.deepEqual(log.played, ['Озвучка B']);

  const back = midway(['Озвучка A', 'Озвучка B'], {}, { globals: { document: doc } });
  doc.visibilityState = 'hidden';
  back.p._midwaySwitch(600, true);
  back.p._playing = true;  // пересоздание помогло, пока вкладка была скрыта
  doc.visibilityState = 'visible';
  back.p._midwayOnVisible();
  await settle();
  assert.deepEqual(back.log.played, []);
});

test('nothing left: «Не получилось продолжить с m:ss» and «Повторить» — the episode again, then the same second',
  async () => {
    const { p, log } = midway(['Озвучка A']);
    assert.equal(p._midwaySwitch(600, true), true);
    await settle();
    assert.deepEqual(log.statuses, ['Ищем у другого источника…', 'Не получилось продолжить с 10:00']);
    assert.equal(log.unavailable, 0, 'not «Видео пока не найдено»: that is for the start');
    p._seekKind = 'frame';
    await log.retry();
    assert.equal(log.episodes, 1);
    assert.equal(p._fallback, null, 'switches start from a clean slate');
    p._midwayReady();
    assert.deepEqual(log.resumes, [[600, { play: true }]]);
  });


test('candidate order mid-episode: dub that seeks, subtitles that seek, dub without, subtitles without', async () => {
  // Пример агента: A упала, B — озвучка без перемотки (Alloha), C — субтитры с перемоткой (CVH): C, с той же секунды
  const urls = { 'Озвучка B': ALLOHA, 'Субтитры C': CVH };
  const { p, log, loaded } = midway(['Озвучка A', 'Озвучка B', 'Субтитры C'], urls);
  assert.equal(p._midwaySwitch(600, true), true);
  await settle();
  assert.deepEqual(log.played, ['Субтитры C']);
  p._seekKind = 'frame';
  await loaded();
  assert.deepEqual(log.notices, ['Переключили на «C» с 10:00']);
  // Без перемотки у всех — как в H2: озвучка раньше субтитров
  const plain = midway(['Озвучка A', 'Субтитры B', 'Озвучка C'], { 'Субтитры B': ALLOHA, 'Озвучка C': ALLOHA });
  plain.p._midwaySwitch(600, true);
  await settle();
  assert.deepEqual(plain.log.played, ['Озвучка C']);
});

test('no seek when the viewer changed the player or the episode before the new frame said frame-ready',
  async () => {
    const urls = { 'Озвучка B': CVH };
    const other = midway(['Озвучка A', 'Озвучка B'], urls);
    other.p._midwaySwitch(600, true);
    await settle();
    other.p._iframeEl.src = '/player/frame?url=another';  // зритель выбрал другую озвучку: тот же элемент, другой адрес
    other.p._seekKind = 'frame';
    other.p._midwayReady();
    assert.deepEqual(other.log.resumes, []);
    const next = midway(['Озвучка A', 'Озвучка B'], urls);
    next.p._midwaySwitch(600, true);
    await settle();
    next.p._iframeEl = { src: next.p._iframeEl.src };  // другая серия: новый элемент кадра
    next.p._seekKind = 'frame';
    next.p._midwayReady();
    assert.deepEqual(next.log.resumes, []);
  });

test("another source mid-episode: the viewer's pick without seeking gives way to a dub that seeks", async () => {
  const kodik = '//kodikplayer.com/seria/1/abc/720p';
  const found = (urls) => async () => ({ dubs: [
    { label: 'Озвучка X', _sourceKey: 'k-x', _src: 'oldyummy', iframeUrl: urls[0] },
    { label: 'Озвучка Y', _sourceKey: 'k-y', _src: 'oldyummy', iframeUrl: urls[1] }] });
  const { p, log } = midway(['Озвучка A'], {}, { alt: found([ALLOHA, kodik]) });
  p._pickDubIndex = () => 0;  // выбор зрителя — X, без перемотки
  assert.equal(p._midwaySwitch(600, true), true);
  await settle();
  assert.deepEqual(log.played, ['Озвучка Y']);
  const kept = midway(['Озвучка A'], {}, { alt: found([CVH, kodik]) });
  kept.p._pickDubIndex = () => 0;  // выбор зрителя с перемоткой — остаётся
  kept.p._midwaySwitch(600, true);
  await settle();
  assert.deepEqual(kept.log.played, ['Озвучка X']);
});
