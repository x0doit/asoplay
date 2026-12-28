/*
 * Чат серии, список в панели: разметка одного комментария и его ветки — аватар, имя, минута «▶ мм:сс», меню «Ещё»,
 * «в ответ Имя», текст (длинный свёрнут), время, «Ответить» и «Нравится»; ответы внутри корневого, «Ещё ответы».
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Методы ChatView (js/chat/view.js), на его прототип их кладёт js/shared/mixin.js: this — список с его deps и
 * состоянием спойлеров (js/chat/spoilers.js).
 */
import { actButton, avatar, h, icon, profileUrl, richText } from "./dom.js";
import { authorName, fmtMoment, fullDate, isSpoiler, plural } from "./logic.js";

const REPLIES = ["ответ", "ответа", "ответов"];

export const commentMethods = {
  /** «Нравится»: сердце и число; гостю — подсказка «Войдите, чтобы отметить». */
  _like(c) {
    const wrap = h("span", "ed-tip comment__like-wrap");
    const b = actButton("comment__like", "like", "Нравится");
    b.setAttribute("aria-pressed", c.liked ? "true" : "false");
    b.append(icon(c.liked ? "fas fa-heart" : "far fa-heart"), h("span", "", c.likes_count ? String(c.likes_count) : ""));
    wrap.append(b);
    const tip = this.deps.guest() && h("span", "ed-tip__bubble", "Войдите, чтобы отметить");
    if (tip) { tip.setAttribute("role", "tooltip"); wrap.append(tip); }
    return wrap;
  },

  /** Минута серии «▶ 04:35»: кнопка перемотки, если плеер умеет, иначе неактивная. */
  _moment(c) {
    const b = actButton("comment__moment", "seek", `Перемотать на ${fmtMoment(c.moment)}`);
    b.append(icon("fas fa-play"), document.createTextNode(fmtMoment(c.moment)));
    b.disabled = !this.deps.canSeek();
    return b;
  },

  /** Комментарий: корневой с минутой и веткой или ответ (аватар 24 px, «в ответ Имя», минута корневого). */
  comment(c, reply = false, rootMoment = null) {
    const item = h("div", "comments__item");
    item.dataset.id = String(c.id);
    item.dataset.moment = String((reply ? rootMoment : c.moment) ?? "");
    const info = h("div", "comment__info");
    const head = h("div", "comment__head");
    const name = h("a", "comment__autor", authorName(c.author));
    Object.assign(name, { href: profileUrl(this.deps.site(), c.author), target: "_blank", rel: "noopener" });
    head.append(name);
    if (!reply && c.moment !== null && c.moment !== undefined) head.append(this._moment(c));
    if (c.can?.delete || c.can?.report) {
      const more = actButton("ed-iconbtn comment__menu-btn", "menu", "Ещё");
      more.setAttribute("aria-haspopup", "menu");
      more.setAttribute("aria-expanded", "false");
      more.append(icon("fas fa-ellipsis-h"));
      head.append(more);
    }
    info.append(head);
    if (reply && c.reply_to?.author && c.reply_to.id !== c.thread) {
      const to = h("div", "comment__replyto", "в ответ ");
      to.append(h("span", "", authorName(c.reply_to.author)));
      info.append(to);
    }
    const text = richText(this.deps.site(), c.text);
    info.append(text);
    this._blur(text, isSpoiler(item.dataset.moment, this.t, this.hide, this.revealed.has(c.id)));
    if (String(c.text || "").length > 140 || (String(c.text).match(/\n/g) || []).length >= 4) {
      text.classList.add("is-collapsed");
      const expand = actButton("comment__expand", "expand", "", "Показать полностью");
      expand.hidden = true;
      info.append(expand);
      requestAnimationFrame(() => { expand.hidden = text.scrollHeight <= text.clientHeight + 2; });
    }
    const bottom = h("div", "comment__bottom");
    const date = h("time", "comment__date", this.deps.ago(c.date));
    date.dataset.ts = String(c.date || 0);
    date.title = fullDate(c.date);
    bottom.append(date);
    if (!this.deps.guest() && c.can?.reply !== false) bottom.append(actButton("comment__reply", "reply", "", "Ответить"));
    bottom.append(this._like(c));
    info.append(bottom);
    if (!reply) {
      const box = h("div", "comment__thread");
      this._fill(box, c, null);
      info.append(box);
    }
    item.append(avatar(this.deps.site(), c.author, reply), info);
    return item;
  },

  /** Ветка корневого по месту в списке; slot — место поля ответа (у свёрнутой ветки — null). */
  thread(root, thread) {
    const item = this.nodes.get(root.id) || this.list.querySelector(`[data-id="${root.id}"]`);
    const box = item?.querySelector(":scope > .comment__info > .comment__thread");
    return box ? this._fill(box, root, thread) : null;
  },

  /** Содержимое ветки: «N ответов» / «Скрыть ответы», ответы, «Ещё ответы» и место поля ответа. */
  _fill(box, root, thread) {
    box.replaceChildren();
    const open = !!thread;
    if (root.replies_count > 0 || open) {
      const toggle = actButton("comments__more", "thread");
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
      toggle.append(icon(open ? "fas fa-chevron-up" : "fas fa-chevron-down"),
        document.createTextNode(open ? "Скрыть ответы" : `${root.replies_count} ${plural(root.replies_count, REPLIES)}`));
      if (root.replies_count > 0) box.append(toggle);
    }
    if (!open) return null;
    const replies = h("div", "comment__replies");
    for (const c of thread.items) replies.append(this.comment(c, true, root.moment));
    if (thread.cursor) replies.append(actButton("comments__more comments__more--replies", "more", "", "Ещё ответы"));
    const slot = h("div", "chat-replyslot");
    replies.append(slot);
    box.append(replies);
    return slot;
  },

  /** Обновить «Нравится» и меню комментария по месту. */
  patch(c) {
    for (const item of this.list.querySelectorAll(`.comments__item[data-id="${c.id}"]`)) {
      const wrap = item.querySelector(":scope > .comment__info > .comment__bottom > .comment__like-wrap");
      if (wrap) wrap.replaceWith(this._like(c));
    }
  },
};
