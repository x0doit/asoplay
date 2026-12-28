/*
 * Наш кадр плеера: hls.js и скорость с клавишами (design/EDDAS/player/frame/04-hls.js, 03-speed.js, 02-events.js).
 * Поток только HLS, своего HLS у браузера нет: попытку браузера кадр обрывает, hls.js грузит с нашего адреса один раз,
 * источник ставит с позиции возврата и до пуска берёт один кусок; сбой сети hls.js — попытка части 4 новым плеером,
 * события снятого плеера не в счёт, смена качества — новый плеер с той же секунды, своей загрузки видео нет. Скорость
 * из меню держится после смены источника; F и M — по месту клавиши (русская раскладка), зажатая M — один раз; M от
 * страницы — тоже.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HLS_SRC, SOURCES, frame } = require("./player-frame-harness.cjs");

/** Подделка hls.js: настройки, обработчики событий, источник, видео; made — все созданные плееры по порядку. */
function fakeHls() {
  const made = [];
  class Hls {
    constructor(config) {
      Object.assign(this, { config, handlers: {}, destroyed: false });
      made.push(this);
    }
    static isSupported() { return true; }
    on(name, fn) { this.handlers[name] = fn; }
    loadSource(url) { this.url = url; }
    attachMedia(media) { this.media = media; }
    destroy() { this.destroyed = true; }
    fire(name, data) { this.handlers[name](name, data); }
  }
  Hls.Events = { FRAG_LOADED: "hlsFragLoaded", ERROR: "hlsError" };
  Hls.ErrorTypes = { NETWORK_ERROR: "networkError", MEDIA_ERROR: "mediaError", OTHER_ERROR: "otherError" };
  return { Hls, made };
}

test("an HLS-only stream the browser cannot play goes through hls.js from our address, from the return point", () => {
  const f = frame({ hls: true });
  const { Hls, made } = fakeHls();
  // Попытка браузера оборвана одной загрузкой, скрипт hls.js — один, с нашего адреса
  assert.deepEqual([f.video.loads, f.video.src], [1, ""]);
  assert.deepEqual(f.scripts().map((s) => s.src), [HLS_SRC]);
  f.fromPage({ type: "asoplay:seek", time: 300 });  // «Продолжить с 5:00», пока hls.js в пути
  f.ctx.Hls = Hls;
  f.scripts()[0].onload();
  assert.equal(made.length, 1);
  assert.deepEqual([made[0].url, made[0].media, made[0].config.startPosition, made[0].config.maxMaxBufferLength],
    [SOURCES[0].url, f.video, 300, 1]);
  f.meta();
  assert.equal(f.times().pop(), 300);
  f.toggle();  // ▶ — запас вперёд на минуту
  assert.equal(made[0].config.maxMaxBufferLength, 60);
  // Сбой сети, после которого hls.js сам не грузит: плашка и попытка через 1 с — новый плеер с той же секунды
  made[0].fire("hlsError", { fatal: true, type: "networkError" });
  assert.deepEqual([f.plate.hidden, f.plate.textContent], [false, "Восстанавливаем видео…"]);
  f.run(1000);
  assert.deepEqual([made.length, made[0].destroyed, made[1].config.startPosition, made[1].config.maxMaxBufferLength],
    [2, true, 300, 60]);
  made[0].fire("hlsError", { fatal: true, type: "networkError" });  // снятый плеер — не в счёт
  assert.equal(f.pending().includes(3000), false);
  f.meta();
  assert.equal(f.plate.hidden, true);
  // Смена качества — новый плеер с другим адресом и той же секундой; своей загрузки видео так и не было
  f.pick(1);
  assert.deepEqual([made.length, made[1].destroyed, made[2].url, made[2].config.startPosition],
    [3, true, SOURCES[1].url, 300]);
  assert.deepEqual([f.video.loads, f.video.src], [1, ""]);
});

test("the speed from the menu survives a quality switch; F and M work by key position, a held M once", () => {
  const f = frame();
  f.playAt(100);
  const speedBtn = f.els["av-speed-btn"], level = f.els["av-level"];
  assert.equal(speedBtn.textContent, "1×");
  f.speed(4);
  assert.deepEqual([f.video.playbackRate, speedBtn.textContent, f.els["av-speed-menu"].buttons[4].className],
    [1.5, "1,5×", "active"]);
  f.pick(1);  // load() сбрасывает скорость — восстановление возвращает выбранную
  f.meta();
  assert.deepEqual([f.video.src, f.video.playbackRate], [SOURCES[1].url, 1.5]);
  assert.equal(f.els["av-pip"].hidden, true);  // браузер без картинки в картинке — кнопки нет
  f.key({ key: "а", code: "KeyF" });
  assert.equal(f.posted.filter((m) => m.type === "asoplay:fullscreen").length, 1);
  f.key({ key: "ь", code: "KeyM" });
  f.key({ key: "ь", code: "KeyM", repeat: true });
  assert.deepEqual([f.video.muted, level.hidden, level.textContent], [true, false, "Звук выключен"]);
  f.fromPage({ type: "asoplay:key", key: "KeyM" });
  assert.deepEqual([f.video.muted, level.textContent], [false, "Громкость 40\u00a0%"]);
});
