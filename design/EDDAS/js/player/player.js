/*
 * Плеер страницы тайтла (class Player). Здесь ядро — создание, запуск (init), строка статуса и уборка плеера;
 * остальные методы ставят на прототип части этой папки (mixin) так же, как методы класса: они не перечисляются.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { bindFrameReload } from "./frame-reload.js";
import * as site from "../shared/site.js";
import { $ } from "../app/base.js";
import { state } from "../app/state.js";
import { titleMethods } from "./titles.js";
import { dubMethods } from "./dubs.js";
import { dubMenuMethods } from "./dub-menu.js";
import { sourceMethods } from "./sources.js";
import { discoveryMethods } from "./discovery.js";
import { progressMethods } from "./progress.js";
import { episodeRowMethods } from "./episode-rows.js";
import { episodeMethods } from "./episodes.js";
import { frameMessageMethods } from "./frame-messages.js";
import { contextMenuMethods } from "./context-menu.js";
import { controlMethods } from "./controls.js";
import { autoNextMethods } from "./autonext.js";
import { gateMethods } from "./gates.js";
import { playbackMethods } from "./playback.js";
import { frameMethods } from "./frame.js";
import { fallbackMethods } from "./fallback.js";
import { midwayMethods } from "./midway.js";
import { silenceMethods } from "./silence.js";
import { statusWatchMethods } from "./status-watch.js";
import { kindMethods } from "./kinds.js";

/** Плеер страницы тайтла: ищет тайтл у источников и строит список серий, выбирает и включает озвучку, держит кадр
 *  плеера (наш или сторонний) и разбирает его сообщения — время, конец серии, громкость, снимок, меню, перемотку;
 *  пишет прогресс и досмотр, ведёт автопереход, «Продолжить» и чат серии; показывает окна «Скоро», «Видео
 *  недоступно» и «Видео пока не найдено». Создаёт его viewAnime, запускает init, убирает destroy */
export class Player {
  /** Плеер тайтла malId: titles — названия для поиска источников, anime — сведения Jikan. Сначала источников,
   *  серий, озвучек и кадра нет, серия 0; пересоздание кадра со свежими ссылками (js/player/frame-reload.js)
   *  подключается сразу, адрес нового кадра даёт _frameReloadUrl */
  constructor({ malId, titles, anime }) {
    this.malId = malId;
    this.titles = titles;
    this.anime = anime;
    this.sources = {};
    this.episodes = [];
    this.currentEp = 0;
    this.art = null;
    this.destroyed = false;
    this.currentDubs = [];
    this.currentDubIdx = 0;
    // Dub carried to the next episode: the viewer's pick, else the first automatic choice.
    this._sessionDubKey = null;
    this._dubsCache = new Map();
    this._reqId = 0;
    this._activeSource = null;
    this._iframeEl = null;
    this._frameHost = "";
    this._frameIsKodik = false;
    this._playing = false;  // видео в плеере играет (сигналы play и pause) — для правила ↑ и ↓ со страницы
    // Переход к другому плееру, когда кадр не играет (js/player/fallback.js): неудачи серии и адрес кадра, с которого
    // был последний переход
    this._fallback = null;
    this._fallbackSrc = "";
    // Состояние сервера по живому соединению (js/player/status-watch.js): источники, которые плеер уже спрашивал
    this._askedSources = new Set();
    // Кадр просит пересоздать его со свежими ссылками (js/player/frame-reload.js)
    this._frameReload = bindFrameReload(this, { frameUrl: (src, extra) => this._frameReloadUrl(src, extra) });
    this._kodikVolumeSent = false;
    this._chat = null;
    this._seekKind = null;
    this._playerContextMenuEl = null;
    this._onPlayerContextMenu = null;
    this._onPlayerMenuOutside = null;
    this._onPlayerMenuKeydown = null;
  }

  /** Запуск плеера: строка «Ищем аниме…» и кнопка «Не работает». Тайтл скрыт в панели по жалобе — renderTakedown;
   *  сервер недоступен — «Бэкенд не запущен»; клип или промо-ролик — своё окно, и поиск закрыт (_gated). По Jikan
   *  ещё не вышел (_premiere): дата впереди или её нет — renderComingSoon, и поиск закрыт (_gated), в том числе для
   *  поздних названий (addTitles → rediscover); дата прошла, а статус старый, — «Ищем серии…» и обычный поиск. Иначе
   *  поиск источников (discoverWithFallback). Готовый источник (_adoptAnyReadySource) или найденный
   *  (_renderFoundSource) берётся после поиска, затем 25 раз через 200 мс, потом пока идёт поиск заново (_red) и
   *  после второго поиска. Ничего: дата прошла — «Премьера была …»; источник узнал тайтл (оценка не ниже 1), а
   *  серий не дал (_matchedNoEps), — «Серий пока нет»; иначе renderUnavailable. Ушли со страницы — остановка */
  async init() {
    this.status("Ищем аниме…");
    this._bindReport();
    this._bindRepost();
    this._watchBackendStatus();
    this._watchKinds();
    // Скрыт в панели Anime Social по жалобе правообладателя: страница есть, видео нет
    if (site.isHidden(this.malId)) { this.renderTakedown(); return; }
    // Сервер не ответил при старте (/health дольше 1,5 с) — ещё не вывод: ждём ok по живому соединению
    if (!state.backendAvailable) {
      this._backendWaiting = true;
      this._waitForStatus("backend", () => this.renderUnavailable("Бэкенд не запущен"));
      return;
    }
    if (this._isNonAnime()) {
      // Late titles must not start a search behind this banner.
      this._gated = true;
      this.renderUnavailable("Это клип или промо-ролик",
        "Плеер показывает сериалы, фильмы и спешлы. Если вы хотите посмотреть конкретно этот ролик, воспользуйтесь поиском.");
      return;
    }
    const premiere = this._premiere();
    // Дата впереди или её нет: «Скоро» без поиска — и поздние названия (addTitles → rediscover) не ищут
    this._gated = !!premiere && premiere.kind !== "passed";
    if (this._gated) { this.renderComingSoon(premiere); return; }
    if (premiere) this.status("Ищем серии…");
    await this.discoverWithFallback();
    if (this.destroyed) return;
    if (this._adoptAnyReadySource() || this._renderFoundSource()) return;

    for (let i = 0; i < 25; i++) {
      await new Promise(r => setTimeout(r, 200));
      if (this.destroyed) return;
      if (this._adoptAnyReadySource() || this._renderFoundSource()) return;
    }
    while (this._red) {
      await new Promise(r => setTimeout(r, 200));
      if (this.destroyed) return;
      if (this._adoptAnyReadySource() || this._renderFoundSource()) return;
    }
    await this.discoverWithFallback();
    if (this.destroyed) return;
    if (this._adoptAnyReadySource() || this._renderFoundSource()) return;
    if (premiere) { this.renderComingSoon(premiere); return; }
    if (this._matchedNoEps) { this.renderComingSoon({ kind: "noeps" }); return; }
    // Источников нет или часть остывает — ждём их по живому соединению, а не пишем «не найдено» сразу
    if (this._sourcesMayCome()) { this._waitForStatus("sources", () => this.renderUnavailable()); return; }
    this.renderUnavailable();
  }

  /** Строка статуса плеера m, слой статуса показывается; прежняя кнопка «Повторить» убирается при каждом вызове. С
   *  retry — новая «Повторить», спиннер скрыт; done — ждать нечего, спиннер скрыт; иначе виден. Нет слоя — строка */
  status(m, { retry, done } = {}) {
    const s = $("#avPlayerStatus");
    if (s) s.textContent = m;
    const o = $("#avPlayerOverlay");
    if (!o) return;
    o.querySelector(".player-retry")?.remove();
    const spinner = o.querySelector(".spinner");
    if (spinner) spinner.hidden = !!(retry || done);
    if (retry) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ed-btn ed-btn--primary player-retry";
      button.textContent = "Повторить";
      button.onclick = retry;
      o.append(button);
    }
    o.classList.remove("hide");
  }

  /** Скрыть слой статуса поверх плеера */
  hideOverlay() { const o = $("#avPlayerOverlay"); if (o) o.classList.add("hide"); }

  /** Плеер уходит со страницы: таймеры сторожей досмотра и тишины, отсчёта, плашки и паузы для «смотрит», меню кадра,
   *  слушатели сообщений, клавиш и полноэкранного режима, «Продолжить», чат и уборка каркаса страницы (_shellCleanup) —
   *  сняты, кадр убран. destroyed — асинхронные шаги дальше ничего не рисуют */
  destroy() {
    this.destroyed = true;
    this._unwatchBackendStatus();
    this._unwatchKinds();
    if (this._fallbackInt) clearInterval(this._fallbackInt);
    if (this._silenceInt) clearInterval(this._silenceInt);
    if (this._countdownInt) clearInterval(this._countdownInt);
    if (this._shotNoticeTimer) clearTimeout(this._shotNoticeTimer);
    this._dropWatchPause();
    this._hidePlayerContextMenu();
    if (this._onMessage) window.removeEventListener("message", this._onMessage);
    this._unbindKeys?.();
    this._resume?.destroy();
    if (this._onFullscreen) document.removeEventListener("fullscreenchange", this._onFullscreen);
    if (this._midwayVisible) document.removeEventListener("visibilitychange", this._midwayVisible);
    this._chat?.destroy();
    this._chat = null;
    if (this._shellCleanup) this._shellCleanup();
    this.destroyPlayer();
  }
}

/** Методы частей — на прототип Player, как у методов класса: не перечисляются, переписываются и удаляются; имя,
 *  которое уже есть на прототипе, — ошибка */
function mixin(target, ...parts) {
  for (const part of parts) {
    for (const [name, desc] of Object.entries(Object.getOwnPropertyDescriptors(part))) {
      if (Object.prototype.hasOwnProperty.call(target.prototype, name)) throw new Error(`Player.${name} twice`);
      Object.defineProperty(target.prototype, name, { ...desc, enumerable: false });
    }
  }
}

mixin(Player, titleMethods,
  dubMethods, dubMenuMethods, sourceMethods, discoveryMethods, progressMethods, episodeRowMethods, episodeMethods,
  frameMessageMethods, contextMenuMethods, controlMethods, autoNextMethods, gateMethods, playbackMethods,
  frameMethods, fallbackMethods, midwayMethods, silenceMethods, statusWatchMethods, kindMethods);
