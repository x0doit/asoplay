/*
 * Кадр плеера: создание — через прокси плеера, с защитой, меню по правому клику и громкостью — и уборка.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { BACKEND, $ } from "../app/base.js";
import { playerVolume } from "./settings.js";

export const frameMethods = {
  /** Кадр плеера для адреса url; нет места плеера — ничего. Правый клик по месту плеера — наше меню (слушатель
   *  ставится один раз). Кадр идёт через прокси плеера (/player/frame); Kodik с адресом серии — напрямую по его
   *  пути с нашего хоста. Прокси на другом адресе, чем страница (локально 127.0.0.1 и localhost меняются местами),
   *  — кадру разрешён свой источник (allow-same-origin). К адресу — громкость и хранилище кадра
   *  (playerVolume.fragment). Кадр защищён: autoplay, fullscreen, picture-in-picture и encrypted-media — для всех,
   *  без allowfullscreen, без referrer, песочница со скриптами и presentation. Кадр уже есть — меняется только
   *  адрес, и только если он другой до #; новый адрес — снимаются отметки Kodik: громкость отправлена (при первом
   *  play новый кадр снова получит сохранённую), старт, отложенная перемотка, — и «играет»; перемотка — по виду
   *  кадра */
  createIframe(url) {
    const c = $("#artplayer");
    if (!c) return;
    if (!this._onPlayerContextMenu) {
      this._onPlayerContextMenu = (event) => {
        event.preventDefault();
        this._showPlayerContextMenu(event.clientX, event.clientY);
      };
      c.addEventListener("contextmenu", this._onPlayerContextMenu);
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
    let playerUrl = `${playerProxyBase}/player/frame?url=${encodeURIComponent(url)}`;
    let allowSameOrigin = proxiedOrigin;
    let frameHost = "";
    try {
      const u = new URL(url);
      frameHost = u.hostname.toLowerCase();
      if (/(\.|^)kodikplayer\.com$/i.test(u.hostname)
          && /^\/(uv|video|seria|episode|season|serial)\//i.test(u.pathname)) {
        playerUrl = new URL(u.pathname + u.search, playerProxyBase || location.origin).href;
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
    if (iframe) {
      hardenFrame(iframe, allowSameOrigin);
      // The fragment only carries the saved volume, so it alone is no reason to reload.
      if (iframe.src.split("#")[0] !== playerUrl.split("#")[0]) {
        iframe.src = playerUrl;
        this._kodikVolumeSent = false;
        this._kodikStarted = false;
        this._kodikPendingSeek = null;
        this._playing = false;
        this._setSeek(this._frameIsKodik ? "kodik" : null);
      }
      this._iframeEl = iframe;
      return;
    }
    this._kodikVolumeSent = false;
    this._kodikStarted = false;
    this._kodikPendingSeek = null;
    this._playing = false;
    this._setSeek(this._frameIsKodik ? "kodik" : null);
    iframe = document.createElement("iframe");
    // Harden third-party players: keep playback features, block popups and
    // top-level navigation attempts from ad scripts inside the iframe.
    hardenFrame(iframe, allowSameOrigin);
    iframe.className = "player-frame";
    iframe.src = playerUrl;
    c.appendChild(iframe);
    this._iframeEl = iframe;
  },

  /** Убрать кадр: слушатель правого клика снят, место плеера очищено */
  destroyPlayer() {
    const c = $("#artplayer");
    if (c && this._onPlayerContextMenu) c.removeEventListener("contextmenu", this._onPlayerContextMenu);
    this._onPlayerContextMenu = null;
    if (c) c.innerHTML = "";
    this._iframeEl = null;
  },
};
