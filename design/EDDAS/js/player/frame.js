/*
 * Кадр плеера: создание — через прокси плеера, с защитой, меню по правому клику и громкостью — и уборка; свой экран
 * iPhone держится, пока в карточке наш кадр (_guardOwnScreen).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { BACKEND, $ } from "../app/base.js";
import { playerVolume } from "./settings.js";
import { dropSkips, syncSkips } from "./skip.js";
import { closeSkipFix } from "./skip-fix.js";
import { exitOwnScreen, ownScreen } from "../shared/screen.js";
import { FRAME_MARK, dropRemote, frameWindow, warmRemote } from "./remote.js";

// Столько свой экран ждёт asoplay:frame-ready после загрузки документа кадра: в WebKit load приходит раньше сообщения
// кадра (до 43 мс, замер в js/player/fallback.js)
const READY_MS = 1000;

export const frameMethods = {
  /** Кадр плеера для адреса url; нет места плеера — ничего. Правый клик по месту плеера — наше меню, загрузка документа
   *  кадра — проверка своего экрана (_guardOwnScreen; слушатели ставятся один раз). Кадр идёт через прокси плеера
   *  (/player/frame); Kodik с адресом серии — напрямую по его пути с нашего хоста; в адресе кадра — метка p=1 (кадр
   *  библиотеки AsoPlayer, js/player/remote.js). Прокси на другом адресе, чем страница (локально 127.0.0.1 и
   *  localhost меняются местами), — кадру разрешён свой источник (allow-same-origin). К адресу — громкость и
   *  хранилище кадра (playerVolume.fragment). Кадр защищён: autoplay, fullscreen,
   *  picture-in-picture и encrypted-media — для всех, без allowfullscreen, без referrer, песочница со скриптами и
   *  presentation. Кадр уже есть — сравниваются полные адреса до # (свойство src всегда полное, а адрес прокси на проде
   *  относительный: BACKEND пуст). Другой — кадру новый адрес; тот же — ничего, а с opts.reload === true
   *  («Повторить») — новое окно кадра с тем же адресом, как в js/player/frame-reload.js (тот же адрес до # браузер
   *  открыл бы без загрузки, как якорь). «Повторить» при любом адресе — новая попытка: ошибки кадра снова в счёт
   *  (_fallbackSrc пуст), счёт пересозданий по просьбе кадра — с нуля (_frameReload.forget). Новый адрес или окно —
   *  снимаются отметки Kodik: громкость отправлена (при первом play новый кадр снова получит сохранённую), старт,
   *  отложенная перемотка, своя разметка (js/player/kodik-marks.js), — «играет», пауза для «смотрит»
   *  (js/player/autonext.js: между сериями оно не гаснет) и сторож тишины (js/player/silence.js); перемотка — по виду
   *  кадра */
  createIframe(url, opts) {
    const reload = opts?.reload === true;
    const c = $("#artplayer");
    if (!c) return;
    if (!this._onPlayerContextMenu) {
      this._onPlayerContextMenu = (event) => {
        event.preventDefault();
        this._showPlayerContextMenu(event.clientX, event.clientY);
      };
      c.addEventListener("contextmenu", this._onPlayerContextMenu);
      // load не всплывает — ловим при захвате: так видна и загрузка нового окна кадра (js/player/frame-reload.js)
      this._onFrameLoad = (event) => { if (event.target === this._iframeEl) this._guardOwnScreen(); };
      c.addEventListener("load", this._onFrameLoad, true);
    }
    const playerProxyBase = (() => {
      if (BACKEND) return BACKEND;
      if (location.protocol === "http:" && location.port === "8787") {
        if (location.hostname === "127.0.0.1") return "http://localhost:8787";
        if (location.hostname === "localhost") return "http://127.0.0.1:8787";
      }
      return BACKEND;
    })();
    const proxiedOrigin = (() => {
      if (!playerProxyBase) return false;
      try { return new URL(playerProxyBase, location.origin).origin !== location.origin; }
      catch (_) { return false; }
    })();
    let playerUrl = `${playerProxyBase}/player/frame?url=${encodeURIComponent(url)}&${FRAME_MARK}`;
    let allowSameOrigin = proxiedOrigin;
    let frameHost = "";
    try {
      const u = new URL(url);
      frameHost = u.hostname.toLowerCase();
      if (/(\.|^)kodikplayer\.com$/i.test(u.hostname)
          && /^\/(uv|video|seria|episode|season|serial)\//i.test(u.pathname)) {
        const query = u.search ? `${u.search}&${FRAME_MARK}` : `?${FRAME_MARK}`;  // к Kodik метка не уйдёт
        playerUrl = new URL(u.pathname + query, playerProxyBase || location.origin).href;
        try { allowSameOrigin = new URL(playerUrl).origin !== location.origin; }
        catch (_) { allowSameOrigin = false; }
      }
    } catch (_) {}
    this._frameHost = frameHost;
    this._frameIsKodik = /(\.|^)kodikplayer\.com$/.test(frameHost);
    playerUrl += playerVolume.fragment(frameHost);
    let iframe = c.querySelector("iframe");
    const hardenFrame = (node, sameOrigin = false) => {
      // Документ плеера за прокси — в CSP-песочнице без allow-same-origin, его адрес непрозрачный. Если прокси на другом
      // адресе, чем страница (локально), разрешение без «*» с ним не совпадало и полного экрана в плеере не было
      node.allow = "autoplay *; fullscreen *; picture-in-picture *; encrypted-media *";
      node.removeAttribute("allowfullscreen");
      node.referrerPolicy = "no-referrer";
      node.setAttribute("sandbox", `allow-scripts allow-presentation${sameOrigin ? " allow-same-origin" : ""}`);
    };
    let same = false;
    if (iframe) {
      hardenFrame(iframe, allowSameOrigin);
      // Свойство src — полный адрес: с ним сравниваем полный, а не относительный адрес прокси (прод). После # — только
      // громкость: она одна не повод перезагружать
      let full = playerUrl;
      try { full = new URL(playerUrl, location.href).href; } catch (_) {}
      same = iframe.src.split("#")[0] === full.split("#")[0];
      if (same && !reload) {
        this._iframeEl = iframe;
        return;
      }
    }
    dropRemote(this);  // связь с кадром библиотеки была у прежнего документа
    warmRemote();  // библиотека — заранее, пока грузится кадр
    this._kodikVolumeSent = false;
    this._kodikStarted = false;
    this._kodikPendingSeek = null;
    this._kodikMarks = null;
    this._kodikSkipShown = false;
    this._ownMarks = this._foreignMarks = this._skipAnswer = null;  // разметка Kodik и края поиска — заново для кадра
    this._foreignAsked = this._skipAsked = "";
    this._playing = false;
    this._dropWatchPause();
    this._silence = null;
    this._chat?.setPlaying(false);  // новый кадр стоит до пуска — полосок чата нет
    this._setSeek(this._frameIsKodik ? "kodik" : null);
    syncSkips(this);  // кнопки поверх видео — по новому кадру (js/player/skip.js)
    if (same) {
      // «Повторить» с тем же адресом: присвоение src было бы переходом по якорю — новое окно, документ загрузится
      const fresh = iframe.cloneNode(false);  // те же sandbox, allow, referrerpolicy и класс
      fresh.src = playerUrl;
      iframe.replaceWith(fresh);
      iframe = fresh;
    } else if (iframe) {
      iframe.src = playerUrl;
    } else {
      iframe = document.createElement("iframe");
      // Harden third-party players: keep playback features, block popups and
      // top-level navigation attempts from ad scripts inside the iframe.
      hardenFrame(iframe, allowSameOrigin);
      iframe.className = "player-frame";
      iframe.src = playerUrl;
      c.appendChild(iframe);
    }
    this._iframeEl = iframe;
    if (reload) {
      // «Повторить» — новая попытка при любом адресе: ошибки кадра снова в счёт (js/player/fallback.js), пересоздания
      // по просьбе кадра — с нуля (отметки адреса, что теперь в окне)
      this._fallbackSrc = "";
      this._frameReload.forget();
    }
  },

  /** Окно нашего кадра для сообщений страницы (js/player/remote.js): у кадра библиотеки — заместитель, иначе окно
   *  iframe; кадра нет — null */
  _frameWindow() {
    return frameWindow(this);
  },

  /** Свой экран держится, пока в карточке наш кадр: «Свернуть» есть только в нём, а системного выхода (Esc, «назад»)
   *  у своего экрана нет. Документ кадра загрузился, а за READY_MS asoplay:frame-ready от этого окна с этим адресом
   *  (_readyFrame, js/player/frame-messages.js) не пришло — Kodik без своего плеера, кадр ошибки сервера, другой плеер
   *  после перехода (js/player/fallback.js): свой экран снимается. Окно или адрес за это время сменились — решит
   *  загрузка нового документа */
  _guardOwnScreen() {
    const iframe = this._iframeEl, src = iframe?.src;
    if (!iframe || !ownScreen()) return;
    setTimeout(() => {
      if (this.destroyed || this._iframeEl !== iframe || iframe.src !== src) return;
      if (this._readyFrame?.el !== iframe || this._readyFrame.src !== src) exitOwnScreen();
    }, READY_MS);
  },

  /** Снять свой экран: на месте плеера окно страницы, где ждать нечего («Видео пока не найдено», «Повторить»), и
   *  «Свернуть» нашего кадра под ним не видно (renderUnavailable в js/player/gates.js, status в player.js) */
  _dropOwnScreen() { exitOwnScreen(); },

  /** Убрать кадр: слушатели правого клика и загрузки кадра сняты, место плеера очищено, связь с кадром библиотеки
   *  и кнопки поверх видео сняты */
  destroyPlayer() {
    const c = $("#artplayer");
    if (c && this._onPlayerContextMenu) c.removeEventListener("contextmenu", this._onPlayerContextMenu);
    if (c && this._onFrameLoad) c.removeEventListener("load", this._onFrameLoad, true);
    this._onPlayerContextMenu = this._onFrameLoad = null;
    if (c) c.innerHTML = "";
    this._iframeEl = null;
    dropRemote(this);
    dropSkips(this);
    closeSkipFix(this, false);  // окно «Неточно?» листом внизу страницы — тоже
  },
};
