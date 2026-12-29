/*
 * Сообщения кадра плеера: плашка поверх плеера, снимок кадра, громкость и хранилище кадра, сообщения нашего кадра
 * (что он умеет, весь экран — полный или свой, js/shared/screen.js), своя разметка кадра Kodik.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $ } from "../app/base.js";
import { playerVolume } from "./settings.js";
import { nextPlayReady } from "./next-play.js";
import { ownStreamMarks, takeKodikMarks, takeKodikSkip } from "./kodik-marks.js";
import { syncSkips } from "./skip.js";
import { enterOwnScreen, exitOwnScreen, ownScreen, ownScreenOnly, screenElement } from "../shared/screen.js";

export const frameMessageMethods = {
  /** Короткая плашка text поверх плеера (#artplayer) на ms (по умолчанию 1,8 с) — одна: новая заменяет прежнюю;
   *  danger (по умолчанию нет) — красная. Без плеера — ничего */
  _flashPlayerNotice(text, danger = false, ms = 1800) {
    const c = $("#artplayer");
    if (!c) return;
    let note = c.querySelector(".player-shot-notice");
    if (!note) {
      note = document.createElement("div");
      note.className = "player-shot-notice";
      note.setAttribute("role", "status");
      c.appendChild(note);
    }
    note.textContent = text;
    note.classList.toggle("is-danger", !!danger);
    clearTimeout(this._shotNoticeTimer);
    this._shotNoticeTimer = setTimeout(() => note.remove(), ms);
  },

  /** Имя файла снимка кадра: AsoPlay-{id тайтла}-ep{серия}-{чч}-{мм}-{сс}.png; время — из payload.time, иначе
   *  последняя позиция плеера */
  _screenshotFilename(payload = {}) {
    const animeId = this.anime?.mal_id || this.anime?.id || "anime";
    const ep = this.episodes[this.currentEp]?.num || this.currentEp + 1 || "episode";
    const secs = Math.max(0, Math.floor(Number(payload.time) || this._lastTime || 0));
    const hh = String(Math.floor(secs / 3600)).padStart(2, "0");
    const mm = String(Math.floor((secs % 3600) / 60)).padStart(2, "0");
    const ss = String(secs % 60).padStart(2, "0");
    return `AsoPlay-${animeId}-ep${ep}-${hh}-${mm}-${ss}.png`;
  },

  /** Сохранить снимок кадра из payload.dataUrl файлом PNG (имя — _screenshotFilename) и плашка «Скриншот
   *  сохранён»; не PNG — «Скриншот недоступен для этого источника», сбой — «Не удалось сохранить скриншот» */
  async _downloadPlayerScreenshot(payload = {}) {
    const dataUrl = String(payload.dataUrl || "");
    if (!dataUrl.startsWith("data:image/png")) {
      this._flashPlayerNotice("Скриншот недоступен для этого источника", true);
      return;
    }
    try {
      const blob = await (await fetch(dataUrl)).blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = this._screenshotFilename(payload);
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      this._flashPlayerNotice("Скриншот сохранён");
    } catch (_) {
      this._flashPlayerNotice("Не удалось сохранить скриншот", true);
    }
  },

  /** Сообщение кадра о снимке: asoplay:screenshot — сохранить снимок, asoplay:screenshot-error — красная плашка с
   *  его текстом (иначе «Скриншот недоступен»). true — если сообщение о снимке, иначе false */
  _handlePlayerScreenshotMessage(data) {
    if (data?.type === "asoplay:screenshot") {
      this._downloadPlayerScreenshot(data);
      return true;
    }
    if (data?.type === "asoplay:screenshot-error") {
      this._flashPlayerNotice(data.message || "Скриншот недоступен", true);
      return true;
    }
    return false;
  },

  /** Сообщения кадра о громкости. asoplay:storage — хранилище кадра для его хоста (playerVolume.rememberStorage);
   *  kodik_player_volume_change (его шлют Kodik и наш кадр) — громкость в хранилище страницы (localStorage
   *  av_player_volume, playerVolume.save); в обоих случаях true. Kodik громкость не хранит: при его первом play
   *  или старте видео ему уходит сохранённая громкость и «без звука», если было, — один раз за кадр; возврат false */
  _handlePlayerVolumeMessage(data) {
    if (data?.type === "asoplay:storage") {
      playerVolume.rememberStorage(this._frameHost, data.entries);
      return true;
    }
    if (data?.key === "kodik_player_volume_change") {
      playerVolume.save(data.value);
      return true;
    }
    // Kodik keeps no volume in its storage; its API takes ours once it plays.
    if (this._frameIsKodik && !this._kodikVolumeSent
        && (data?.key === "kodik_player_play" || data?.key === "kodik_player_video_started")) {
      this._kodikVolumeSent = true;
      const saved = playerVolume.load();
      const target = this._iframeEl?.contentWindow;
      if (saved && target) {
        target.postMessage({ key: "kodik_player_api", value: { method: "volume", volume: saved.volume } }, "*");
        if (saved.muted) target.postMessage({ key: "kodik_player_api", value: { method: "mute" } }, "*");
      }
    }
    return false;
  },

  /** Сообщения нашего кадра. asoplay:frame-ready — что кадр умеет: перематывать (seek), принимать клавиши (keys),
   *  ↑ и ↓ (volumeKeys: кадр со старым кодом их не берёт, ими листают страницу), просить пересоздания (recover);
   *  пересозданный по просьбе — перемотка к позиции, а пуск — если зритель хотел показ (_frameReload.ready); кадр
   *  после перехода посреди серии — перемотка к той же секунде и пуск (_midwayReady); кадр следующей серии после
   *  автоперехода — пуск с начала (nextPlayReady). Наш кадр и по адресу Kodik (свой плеер,
   *  core/modules/player/kodik_own.py) — дальше наш, без API Kodik: перемотка, ждавшая старта Kodik, уходит ему, своя
   *  разметка его озвучки (marks) — своя, первой в цепочке краёв, как у кадра Kodik (ownStreamMarks). Окно и адрес
   *  нашего кадра запоминаются: свой экран держится, пока в карточке наш кадр (_guardOwnScreen, js/player/frame.js).
   *  asoplay:fullscreen — раскрыть на весь экран карточку плеера: видео, полоски и колонку чата
   *  (js/chat/fullscreen.js), а если что-то уже на весь экран — выйти; где блок страницы на весь экран не раскрыть
   *  (iPhone) — своим экраном (js/shared/screen.js). Кадру ответ «раскрыта» — сразу: с колонкой он
   *  уже экрана и, не дождавшись ответа 600 мс, раскрылся бы сам поверх неё; не вышло (браузер не передал странице
   *  нажатие) — ответ failed, и кадр раскрывается сам, без полосок. asoplay:controls — видна ли панель кадра: значок
   *  чата во весь экран гаснет вместе с ней. asoplay:skips — своя разметка кадра Kodik (js/player/kodik-marks.js):
   *  приходит раньше отсечки первых 5 с, кнопки сверяются сразу; asoplay:kodik-skip — видна ли кнопка Kodik
   *  «Пропустить», кнопки сверяются тоже сразу. true — если сообщение из этих, иначе false */
  _handleChatFrameMessage(data) {
    if (takeKodikMarks(this, data) || takeKodikSkip(this, data)) { syncSkips(this); return true; }
    if (data?.type === "asoplay:frame-ready") {
      const pending = this._frameIsKodik ? this._kodikPendingSeek : null;
      this._frameIsKodik = false;
      this._kodikPendingSeek = null;
      ownStreamMarks(this, data.marks);
      this._readyFrame = { el: this._iframeEl, src: this._iframeEl?.src };
      this._setSeek(data.seek === true ? "frame" : null);
      this._frameKeys = data.keys === true;
      this._frameVolumeKeys = data.volumeKeys === true;  // кадр со старым кодом ↑ и ↓ не берёт — им листают страницу
      this._frameRecover = data.recover === true;
      if (ownScreenOnly()) this._sendScreen();  // свой экран кадр знает до нажатия: иначе раскроет родной экран видео
      this._frameReload.ready();  // пересоздан по просьбе: перемотка к позиции и пуск
      this._midwayReady();  // поставлен переходом посреди серии (js/player/midway.js): та же секунда и пуск
      nextPlayReady(this);  // следующая серия после автоперехода (js/player/next-play.js): пуск с начала
      if (pending != null) this._resumePlay(pending);
      return true;
    }
    if (data?.type === "asoplay:controls") { this._chat?.frameControls(data.shown === true); return true; }
    if (data?.type !== "asoplay:fullscreen") return false;
    const box = $("#avPlayerCard");
    // failed — страница не смогла (браузер не передал ей нажатие): кадр раскрывается сам, без полосок; own — у
    // страницы свой экран вместо полного
    const reply = (on, failed = false) => this._frameWindow()?.postMessage(
      { type: "asoplay:fullscreen-state", on, failed, own: ownScreenOnly() }, "*");
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else if (ownScreen()) { exitOwnScreen(); reply(false); }
    else if (box?.requestFullscreen) {
      this._chat?.screenAsked();  // где стоит страница — до запроса: при входе браузер может её сдвинуть
      reply(true);
      box.requestFullscreen().catch(() => reply(false, true));
    }
    else if (box && ownScreenOnly()) { this._chat?.screenAsked(); enterOwnScreen(box); reply(true); }
    else reply(false, true);
    return true;
  },

  /** Кадру — раскрыта ли карточка плеера (во весь экран или своим экраном) и есть ли у страницы свой экран: на нём
   *  кадр показывает «Плеер iPhone» и значок «Свернуть», а его кнопка полного экрана просит страницу, а не видео */
  _sendScreen() {
    const card = $("#avPlayerCard");
    const on = !!card && screenElement() === card;
    this._frameWindow()?.postMessage({ type: "asoplay:fullscreen-state", on, own: ownScreenOnly() }, "*");
  },

  /** Попросить кадр снять снимок (asoplay:capture-screenshot); кадра нет или сбой — плашка «Скриншот недоступен
   *  для этого плеера» */
  _requestPlayerScreenshot() {
    try {
      const target = this._frameWindow();
      if (!target) throw new Error("iframe unavailable");
      target.postMessage({ type: "asoplay:capture-screenshot" }, "*");
    } catch (_) {
      this._flashPlayerNotice("Скриншот недоступен для этого плеера", true);
    }
  },
};
