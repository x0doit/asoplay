/*
 * Чат серии во весь экран — методы EpisodeChat (js/chat/episode-chat.js), на его прототип их кладёт js/shared/mixin.js.
 * Во весь экран раскрывается карточка плеера (#avPlayerCard): видео и колонка чата справа; на iPhone — своим экраном
 * (js/shared/screen.js), так же. Кадр плеера не переносится (перенос iframe его перезагружает) — на время полного
 * экрана в карточку переходит панель чата, потом возвращается.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Ответы владельца 07.12: полоски идут и при открытой колонке; выключатель чата — прямо во весь экран, полоски — только
 * при включённом чате; колонка и полоски всегда тёмные; телефон вертикально — без колонки, значок открывает лист снизу,
 * как на странице; клавиатура видео не останавливает. Значок слева сверху на видео — число и выключатель — виден, пока
 * колонки нет, и прячется вместе с панелью кадра; крестик колонки только прячет её. Гость «Войти» — выход из полного
 * экрана и обычный вход (js/player/controls.js).
 */
import { actButton, h, icon } from "./dom.js";
import { onScreenChange, screenElement } from "../shared/screen.js";

const PORTRAIT = "(orientation: portrait)";

export const fullscreenMethods = {
  /** Значок поверх видео (число и выключатель) и слушатель полноэкранного режима. */
  _fsBind() {
    this.fs = false;
    this.fsCol = false;
    this.fsPill = h("div", "fs-chat");
    const open = actButton("fs-chat__open", "", "Чат серии");
    this.fsCount = h("span", "fs-chat__count");
    this.fsCount.hidden = true;
    open.append(icon("fas fa-comments"), this.fsCount);
    open.addEventListener("click", () => this._fsShow());
    const label = h("label", "ed-switch fs-chat__switch");
    label.title = "Чат";
    this.fsSwitch = h("input");
    this.fsSwitch.type = "checkbox";
    this.fsSwitch.setAttribute("role", "switch");
    this.fsSwitch.setAttribute("aria-label", "Чат");
    this.fsSwitch.addEventListener("change", () => this._fsTurn(this.fsSwitch.checked));
    label.append(this.fsSwitch);
    this.fsPill.append(open, label);
    // Мышь над значком кадру не видна, и его панель гаснет: значок под мышью не прячется
    this.fsPill.addEventListener("pointerenter", () => { this._fsHover = true; this._fsIdle(); });
    this.fsPill.addEventListener("pointerleave", () => { this._fsHover = false; this._fsIdle(); });
    this._fsOff = onScreenChange(() => this._fsChange());
  },

  /** Карточка плеера раскрылась или свернулась (кнопкой кадра, Esc или системой; свой экран — его событием).
   *  Раскрылась: тема тёмная (выбор зрителя не меняется), панель — в карточку, колонка — если чат был открыт, значок —
   *  на видео. Свернулась: панель — на своё место, тема — ровно прежняя (и «не было»), страница — где стояла, чат — как
   *  был. */
  _fsChange() {
    const on = !!this.card && screenElement() === this.card;
    if (on === this.fs) return;
    this.fs = on;
    const top = this.list.scrollTop;
    if (on) {
      this._fsY = this._fsAsked ?? window.scrollY;
      this._fsAsked = null;
      this._fsTheme = document.documentElement.getAttribute("data-theme");
      document.documentElement.setAttribute("data-theme", "dark");
      this.fsCol = this.open;
      this._fsHome = [this.panel.parentNode, this.panel.nextSibling];
      this.card.append(this.panel);
      this.video?.append(this.fsPill);
    } else {
      // Меню «Ещё» стоит по месту полного экрана, а Esc до страницы не доходит — закрыть
      this.actions.closeMenu();
      this._fsRestore();
      const [home, next] = this._fsHome || [this.sidebar, null];
      home?.insertBefore(this.panel, next?.parentNode === home ? next : null);
      // Пока карточка была во весь экран, её не было в потоке страницы — страница встаёт, где стояла
      window.scrollTo({ top: this._fsY || 0, behavior: "instant" });
    }
    this._fsLayout();
    this.list.scrollTop = top;
  },

  /** Вне полного экрана: тема зрителя, без значка и раскладок полного экрана. */
  _fsRestore() {
    const theme = this._fsTheme;
    if (theme === null || theme === undefined) document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", theme);
    this.fsPill.remove();
    this.card?.classList.remove("is-fs-col", "is-fs-sheet");
    this.panel.classList.remove("is-typing");
    this.panel.style.height = "";
  },

  /** Раскладка по состоянию. Во весь экран колонка (телефон вертикально — лист) видна, если чат включён и не скрыт;
   *  значок — пока её нет, выключатель — как чат. Вне полного экрана — панель открытого чата на странице. */
  _fsLayout() {
    if (!this.fs) {
      this.panel.hidden = !this.open;
      if (this.open) this._place();
      return;
    }
    const shown = this.open && this.fsCol;
    const sheet = shown && this._fsSheet();
    this.card.classList.toggle("is-fs-col", shown && !sheet);
    this.card.classList.toggle("is-fs-sheet", sheet);
    this.panel.hidden = !shown;
    this.fsPill.hidden = shown;
    this.fsSwitch.checked = this.open;
    if (this.open) this._place();
  },

  /** Во весь экран вместо колонки лист — экран стоит вертикально (телефон, планшет). */
  _fsSheet() {
    return window.matchMedia(PORTRAIT).matches;
  },

  /** Значок: показать колонку; выключенный чат включается. */
  _fsShow() {
    this.fsCol = true;
    if (this.open) this._fsLayout();
    else this.show();
  },

  /** Выключатель: включить чат (колонка остаётся скрытой, идут полоски) или выключить его вместе с полосками. */
  _fsTurn(on) {
    if (on) this.show();
    else this.close();
    this.fsSwitch.checked = this.open;  // без серии чат не открывается
  },

  /** Крестик колонки и смахивание листа: во весь экран колонка только прячется (чат и полоски идут), на странице
   *  чат закрывается. */
  _dismiss() {
    if (!this.fs) { this.close(); return; }
    this.fsCol = false;
    this._fsLayout();
  },

  /** Телефон боком во весь экран: открыта клавиатура — низ колонки над ней (visualViewport), голова на время ввода
   *  прячется, видео идёт; убрали — колонка снова во всю высоту. */
  _fsKeyboard() {
    const vv = window.visualViewport;
    const keyboard = vv ? Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop)) : 0;
    const typing = keyboard > 80;  // меньше клавиатура не бывает; так не мешают доли пикселя
    this.panel.style.height = typing ? `${innerHeight - keyboard}px` : "";
    this.panel.classList.toggle("is-typing", typing);
  },

  /** Кадр сообщил, видна ли его панель: значок гаснет и появляется вместе с ней. */
  frameControls(shown) {
    this._fsShown = !!shown;
    this._fsIdle();
  },

  /** Карточку просят раскрыть (кнопкой кадра, js/player/frame-messages.js): страница запоминает, где стоит. Входя во
   *  весь экран, браузер может сдвинуть её ещё до события (Chrome на ширине 1280 — на 3 px), и после выхода она
   *  вставала бы туда, а не где стояла. */
  screenAsked() {
    this._fsAsked = window.scrollY;
  },

  /** Значок гаснет, когда панель кадра скрыта и мыши над ним нет. */
  _fsIdle() {
    this.fsPill.classList.toggle("is-idle", this._fsShown === false && !this._fsHover);
  },

  /** Страница уходит: тема зрителя на месте, слушатель снят. */
  _fsUnbind() {
    this._fsOff?.();
    if (this.fs) { this.fs = false; this._fsRestore(); }
  },
};
