/*
 * Чат серии, раскладка — методы EpisodeChat (js/chat/episode-chat.js), на его прототип их кладёт
 * js/shared/mixin.js: от 1024 px колонка справа от плеера вровень с его карточкой, уже — лист снизу под видео. Во весь
 * экран (js/chat/fullscreen.js) — колонка справа от видео во всю высоту, телефон вертикально — лист под видео.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

const SHEET = "(max-width: 1023.98px)";

export const placeMethods = {
  /** Лист снизу на узком экране или колонка справа; высота колонки — как у карточки плеера, во весь экран — по
   *  клавиатуре телефона. */
  _place() {
    this.sheet = this.fs ? this._fsSheet() : window.matchMedia(SHEET).matches;
    this.panel.classList.toggle("is-sheet", this.sheet);
    document.documentElement.classList.toggle("chat-sheet-open", this.sheet);
    if (!this.sheet) {
      this.panel.style.top = this.panel.style.bottom = "";
      if (this.fs) this._fsKeyboard();
      else this._fitHeight();
      return;
    }
    this.panel.style.height = "";
    const header = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--header-h")) || 56;
    const box = this.video?.getBoundingClientRect();
    if (box && !this.fs && Math.abs(box.top - header) > 1) {
      window.scrollBy({ top: box.top - header, behavior: "instant" });
    }
    const bottom = this.video?.getBoundingClientRect().bottom || header;
    this.panel.style.top = `${Math.round(Math.min(bottom, innerHeight * 0.35))}px`;
    const vv = window.visualViewport;
    this.panel.style.bottom = vv ? `${Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop))}px` : "0px";
  },

  /** Колонка чата вровень с колонкой плеера: верх — как у вкладок сезонов, низ — как у карточки (не ниже 420 px). */
  _fitHeight() {
    if (!this.open || this.sheet || this.fs || !this.card) return;
    const top = (this.card.parentElement || this.card).getBoundingClientRect().top;
    this.panel.style.height = `${Math.max(420, Math.round(this.card.getBoundingClientRect().bottom - top))}px`;
    this._announce();
  },
};
