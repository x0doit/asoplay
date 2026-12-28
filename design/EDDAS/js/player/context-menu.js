/*
 * Меню кадра плеера по правому клику: снимок, ссылка на тайтл, AnimeSocial.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";

export const contextMenuMethods = {
  /** Ссылка на эту страницу тайтла: путь страницы на этом сайте, без запроса и якоря; без пути или при сбое —
   *  /anime/{id}/ */
  _playerAnimeUrl() {
    try {
      return new URL(location.pathname || `/anime/${this.malId}/`, location.origin).href;
    } catch (_) {
      return `${location.origin}/anime/${this.malId}/`;
    }
  },

  /** Скопировать ссылку на тайтл (_playerAnimeUrl): буфер обмена браузера, без него — старым способом через
   *  скрытое поле; плашка «Ссылка на аниме скопирована» или «Не удалось скопировать ссылку» */
  async _copyPlayerAnimeLink() {
    const url = this._playerAnimeUrl();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error("clipboard unavailable");
      }
      this._flashPlayerNotice("Ссылка на аниме скопирована");
    } catch (_) {
      try {
        const field = document.createElement("textarea");
        field.value = url;
        field.setAttribute("readonly", "");
        field.style.cssText = "position:fixed;left:-9999px;top:-9999px";
        document.body.appendChild(field);
        field.select();
        document.execCommand("copy");
        field.remove();
        this._flashPlayerNotice("Ссылка на аниме скопирована");
      } catch {
        this._flashPlayerNotice("Не удалось скопировать ссылку", true);
      }
    }
  },

  /** Убрать меню кадра со страницы вместе со слушателями клика мимо и Esc */
  _hidePlayerContextMenu() {
    this._playerContextMenuEl?.remove();
    this._playerContextMenuEl = null;
    if (this._onPlayerMenuOutside) {
      document.removeEventListener("pointerdown", this._onPlayerMenuOutside, true);
      this._onPlayerMenuOutside = null;
    }
    if (this._onPlayerMenuKeydown) {
      document.removeEventListener("keydown", this._onPlayerMenuKeydown);
      this._onPlayerMenuKeydown = null;
    }
  },

  /** Пункт меню кадра: меню закрывается; screenshot — снимок, copy-link — ссылка на тайтл, animesocial —
   *  сайт соцсети из конфига (social.site_url) в новой вкладке, без адреса — ничего; другое — только закрыть */
  _runPlayerMenuAction(action) {
    this._hidePlayerContextMenu();
    if (action === "screenshot") this._requestPlayerScreenshot();
    else if (action === "copy-link") this._copyPlayerAnimeLink();
    else if (action === "animesocial") {
      const site = account.socialSiteUrl();
      if (site) window.open(site, "_blank", "noopener,noreferrer");
    }
  },

  /** Меню кадра у точки (clientX, clientY), в видимой ширине с отступом 8 px: «Сделать скриншот», «Копировать
   *  ссылку на аниме», «Открыть AnimeSocial» и подпись «AsoPlayer 0.0.1»; прежнее закрывается. Закрывают меню клик
   *  мимо и Esc — их слушатели ставятся со следующего тика */
  _showPlayerContextMenu(clientX, clientY) {
    this._hidePlayerContextMenu();
    const menu = document.createElement("div");
    menu.className = "ed-menu asoplayer-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <button type="button" class="ed-menu__item" role="menuitem" data-action="screenshot"><i class="fas fa-camera" aria-hidden="true"></i>Сделать скриншот</button>
      <button type="button" class="ed-menu__item" role="menuitem" data-action="copy-link"><i class="fas fa-link" aria-hidden="true"></i>Копировать ссылку на аниме</button>
      <button type="button" class="ed-menu__item" role="menuitem" data-action="animesocial"><i class="fas fa-users" aria-hidden="true"></i>Открыть AnimeSocial</button>
      <div class="ed-menu__divider" role="separator"></div>
      <div class="asoplayer-menu-brand">AsoPlayer 0.0.1</div>
    `;
    menu.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-action]");
      if (!button) return;
      this._runPlayerMenuAction(button.dataset.action);
    });
    document.body.appendChild(menu);
    const gap = 8;
    const rect = menu.getBoundingClientRect();
    // Видимая ширина: прямоугольник корня — без жёлоба полосы прокрутки (у html нет полей и ширины)
    const maxX = Math.max(gap, document.documentElement.getBoundingClientRect().width - rect.width - gap);
    const maxY = Math.max(gap, window.innerHeight - rect.height - gap);
    menu.style.left = `${Math.min(Math.max(gap, clientX), maxX)}px`;
    menu.style.top = `${Math.min(Math.max(gap, clientY), maxY)}px`;
    this._playerContextMenuEl = menu;
    this._onPlayerMenuOutside = (event) => {
      if (!this._playerContextMenuEl?.contains(event.target)) this._hidePlayerContextMenu();
    };
    this._onPlayerMenuKeydown = (event) => {
      if (event.key === "Escape") this._hidePlayerContextMenu();
    };
    setTimeout(() => {
      document.addEventListener("pointerdown", this._onPlayerMenuOutside, true);
      document.addEventListener("keydown", this._onPlayerMenuKeydown);
    }, 0);
  },

  /** Сообщения кадра о меню: asoplay:player-pointerdown — нажатие в кадре закрывает меню;
   *  asoplay:player-context-menu — меню в точке нажатия (координаты кадра плюс его место на странице). true — если
   *  сообщение из этих, иначе false */
  _handlePlayerContextMenuMessage(data) {
    if (data?.type === "asoplay:player-pointerdown") {
      this._hidePlayerContextMenu();
      return true;
    }
    if (data?.type !== "asoplay:player-context-menu") return false;
    const iframe = this._iframeEl;
    const rect = iframe?.getBoundingClientRect?.();
    const baseX = rect ? rect.left : 0;
    const baseY = rect ? rect.top : 0;
    const x = baseX + (Number(data.x) || 0);
    const y = baseY + (Number(data.y) || 0);
    this._showPlayerContextMenu(x, y);
    return true;
  },
};
