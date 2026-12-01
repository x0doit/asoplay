/*
 * Кадр плеера с тем же адресом (js/player/frame.js, createIframe; З44). Свойство src окна — всегда полный адрес, а
 * адрес прокси на проде относительный (BACKEND пуст): сравниваются полные адреса до #. Тот же адрес — ничего: ни src,
 * ни нового окна, отметки кадра целы; reload («Повторить») — новое окно с тем же адресом, как в
 * js/player/frame-reload.js, отметки сняты; другой адрес — src. «Повторить» при любом адресе — новая попытка: счёт
 * пересозданий по просьбе кадра с нуля, ошибка нового кадра снова ведёт к другому плееру. Страницы две: прод (адрес
 * кадра относительный) и локальная (127.0.0.1:8787, прокси http://localhost:8787). reload — только у «Повторить»
 * (сбой озвучки, сбой загрузки озвучек, «Не получилось продолжить»), не у той же озвучки из окна озвучек и не у null
 * или события вторым аргументом playDub и playEpisode. Заглушки — player-frame-retry-stub.cjs.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { last } = require('./player-harness.cjs');
const { ERROR, settle } = require('./player-fallback-stub.cjs');
const { CVH, OTHER, PROD, PAGES, base, flush, memoryStorage, framed, reloading } =
  require('./player-frame-retry-stub.cjs');

for (const [name, page, prefix] of PAGES) {
  test(`${name}: the same address before # — nothing: no src, no new window, the frame state stays`, () => {
    const { p, box, forgot } = framed(page, { localStorage: memoryStorage() });
    p.createIframe(CVH);
    const frame = box.frame;
    assert.ok(frame.src.startsWith(prefix), frame.src);
    p._setSeek('frame');  // наш кадр сказал frame-ready с перемоткой
    p._playing = true;
    last().playerVolume.save(0.5);  // громкость сменилась: после # другое, до # — то же
    p.createIframe(CVH);
    assert.deepEqual([box.frame === frame, frame.sets, p._iframeEl === frame], [true, 1, true]);
    assert.deepEqual([p._playing, p._seekKind, forgot.length], [true, 'frame', 0]);
  });

  test(`${name}: reload with the same address — a new window, the state reset, the count of rebuilds forgotten`,
    () => {
      const { p, box, forgot } = framed(page);
      p.createIframe(CVH);
      const old = box.frame;
      p._setSeek('frame');
      Object.assign(p, { _playing: true, _kodikStarted: true, _kodikVolumeSent: true, _kodikPendingSeek: 30 });
      p.createIframe(CVH, { reload: true });
      const fresh = box.frame;
      assert.notEqual(fresh, old, 'a new window');
      assert.deepEqual([old.connected, old.sets], [false, 1], 'the old one left the page without an anchor jump');
      assert.deepEqual([base(fresh.src), fresh.attrs.sandbox], [base(old.src), old.attrs.sandbox]);
      assert.equal(p._iframeEl, fresh);
      assert.deepEqual([p._playing, p._seekKind, p._kodikStarted, p._kodikVolumeSent, p._kodikPendingSeek],
        [false, null, false, false, null]);
      assert.deepEqual([forgot.length, forgot[0] === fresh], [1, true], 'forgotten with the new window in place');
      const handoff = JSON.parse(decodeURIComponent(fresh.src.split('#asoplay=')[1]));
      assert.equal(handoff.rebuilt, undefined, "the viewer's «Повторить» is no rebuild: the frame keeps its attempt 1");
    });

  test(`${name}: another address — src of the same window, the state reset`, () => {
    const { p, box, forgot } = framed(page);
    p.createIframe(CVH);
    const frame = box.frame;
    p._setSeek('frame');
    p._playing = true;
    p.createIframe(OTHER);
    assert.deepEqual([box.frame === frame, frame.sets], [true, 2]);
    assert.equal(base(frame.src), prefix + encodeURIComponent(OTHER));
    assert.deepEqual([p._playing, p._seekKind, forgot.length], [false, null, 0]);
  });

  test(`${name}: reload to another address forgets its earlier rebuild: the next request rebuilds, not switches`,
    async () => {
      const { p, box } = framed(page);
      const { switches, ask } = reloading(p, box);
      p.createIframe(CVH);
      await ask();  // кадр CVH пересоздан — у его адреса отметка
      p.createIframe(OTHER);  // другая озвучка в том же окне
      p.createIframe(CVH, { reload: true });  // «Повторить»: снова CVH, а в окне был другой адрес
      const shown = box.frame;
      assert.equal(base(shown.src), prefix + encodeURIComponent(CVH));
      await ask();
      assert.deepEqual([switches.length, box.frame !== shown], [0, true], 'a rebuild, as for the first request');
      await ask();
      assert.deepEqual(switches, [600], 'the second one in 10 minutes: the switch');
    });
}

test('after a manual reload the next request of the frame rebuilds it again: the count starts afresh', async () => {
  const { p, box } = framed(PROD);
  const { switches, ask } = reloading(p, box);
  p.createIframe(CVH);
  await ask();  // первая просьба — пересоздание
  const rebuilt = box.frame;
  p.createIframe(CVH, { reload: true });  // «Повторить»
  const fresh = box.frame;
  assert.notEqual(fresh, rebuilt);
  await ask();
  assert.deepEqual([switches.length, box.frame !== fresh], [0, true], 'the first request again: a rebuild');
  await ask();
  assert.deepEqual(switches, [600], 'the second one in 10 minutes: the switch');
});

test('a manual reload is a new attempt: an error of the new window counts again and the next dub plays', async () => {
  const { p, box } = framed(PROD);
  p.currentDubs = [{ label: 'Озвучка A', iframeUrl: CVH }, { label: 'Озвучка B', iframeUrl: OTHER }];
  await p.playDub(0);
  p._fallbackSrc = p._frameSrc();  // кадр A уже не сыграл (ошибка или переход посреди серии, _midwayGo)
  p._handleFrameErrorMessage(ERROR);  // та же ошибка того же окна — не в счёт
  await settle();
  assert.equal(p.currentDubIdx, 0);
  await p.playDub(0, { reload: true });  // «Повторить»: новое окно с тем же адресом
  p._handleFrameErrorMessage(ERROR);  // ошибка нового окна
  await settle();
  assert.deepEqual([p.currentDubs[p.currentDubIdx].label, base(box.frame.src).endsWith(encodeURIComponent(OTHER))],
    ['Озвучка B', true]);
});

test('playDub and playEpisode with null or an event as the second argument: no reload and no crash', async () => {
  const { p, box, calls } = framed(PROD);
  await p.playDub(0);
  const frame = box.frame;
  for (const second of [null, new Event('click')]) {
    assert.equal(await p.playDub(0, second), true);
    await p.playEpisode(0, second);
  }
  assert.deepEqual(calls, [false, false, false, false, false]);
  assert.deepEqual([box.frame === frame, frame.sets], [true, 1]);
});

test('«Повторить» of a failed dub, of failed dubs and of «Не получилось продолжить» reloads the frame', async () => {
  const { p, box, calls, retries } = framed(PROD);
  await p.playDub(0);
  const retried = async (what) => {
    const before = box.frame;
    await retries.pop()();
    assert.deepEqual([calls.at(-1), box.frame !== before], [true, true], what);
  };
  last().dubFailed(p, 0);
  await retried('dubFailed');
  // Озвучки серии не загрузились: «Не удалось загрузить озвучки» с повтором
  let fail = true;
  p._dubsCache.clear();
  p._loadEpisodeDubs = async () => {
    if (fail) throw new Error('502');
    return [{ label: 'Озвучка A', iframeUrl: CVH }];
  };
  p._tryAlternativeSourceForEpisode = async () => null;
  await p.playEpisode(0);
  fail = false;
  await retried('playEpisode');
  p._fallback = { num: 1, at: 600 };
  p._midwayGiveUp();
  await retried('_midwayGiveUp');
  assert.deepEqual([p._fallback, p._midwayResume.at, p._midwayResume.frame === box.frame], [null, 600, true]);
});

test('the dub that plays, chosen again in the dub menu, keeps its window: no reload', async () => {
  const { p, box, nodes, calls } = framed(PROD);
  await p.playDub(0);  // окно озвучек нарисовано: «Озвучка A» в нём
  const frame = box.frame;
  p._playing = true;
  nodes['#avDubTabs'].children[0].children[0].children[0].listeners.click();
  await flush();
  assert.deepEqual(calls, [false, false]);
  assert.deepEqual([box.frame === frame, frame.sets, p._playing], [true, 1, true]);
});
