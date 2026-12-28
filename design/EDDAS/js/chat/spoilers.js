/*
 * Чат серии, список в панели: размытые спойлеры — текст комментария ниже «Сейчас» размыт, для экранных чтецов вместо
 * него подпись; переключатель «Спойлеры» и открытые человеком комментарии.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Методы ChatView (js/chat/view.js), на его прототип их кладёт js/shared/mixin.js: this — список (t, hide, revealed).
 */
import { isSpoiler } from "./logic.js";

const SPOILER = "Спойлер, нажмите, чтобы показать";

export const spoilerMethods = {
  /** Размыть текст комментария (спойлер) или вернуть: размытый — кнопка с подписью для экранных чтецов. */
  _blur(text, on) {
    if (text.classList.contains("is-spoiler") === on) return;
    text.classList.toggle("is-spoiler", on);
    for (const a of text.querySelectorAll("a")) a.tabIndex = on ? -1 : 0;
    if (on) { text.setAttribute("role", "button"); text.tabIndex = 0; text.setAttribute("aria-label", SPOILER); }
    else { text.removeAttribute("role"); text.removeAttribute("tabindex"); text.removeAttribute("aria-label"); }
  },

  /** Спойлеры по времени серии t: ниже «Сейчас» размыто, выше — нет; открытые человеком остаются открытыми. */
  spoilers(t = this.t) {
    this.t = t;
    for (const item of this.list.querySelectorAll(".comments__item")) {
      const text = item.querySelector(":scope > .comment__info > .comment__text");
      if (text) this._blur(text, isSpoiler(item.dataset.moment, t, this.hide, this.revealed.has(Number(item.dataset.id))));
    }
  },

  /** Переключатель «Спойлеры»: hide — размывать ещё не просмотренное. */
  setHide(hide) {
    this.hide = hide;
    this.spoilers();
  },

  /** Человек открыл один спойлер. */
  _reveal(text) {
    this.revealed.add(Number(text.closest(".comments__item").dataset.id));
    this._blur(text, false);
  },
};
