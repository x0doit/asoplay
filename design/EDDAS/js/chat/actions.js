/*
 * Чат серии, действия человека: написать на минуте серии, ответить в ветке, «Нравится», подсказки гостю и сообщения
 * об отказах. Меню «Ещё» (удалить свой, пожаловаться) — js/chat/actions-menu.js, на прототип ChatActions его кладёт
 * js/shared/mixin.js.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Минута нового комментария — та, на которой человек начал печатать (пока поле пустое, подсказка показывает текущую).
 * Ответу своей минуты на экране нет, но в запросе уходит минута корневого: по договору ответ на уже удалённый
 * комментарий публикуется корневым и так остаётся в чате на той же минуте. Гостю: «Ответить» нет, вместо поля —
 * «Войдите, чтобы написать», у сердца — «Войдите, чтобы отметить».
 */
import { mixin } from "../shared/mixin.js";
import { menuMethods } from "./actions-menu.js";
import { request } from "./api.js";
import { actButton, h, icon } from "./dom.js";
import { authorName, fmtMoment, isRoot } from "./logic.js";

const REFUSALS = {
  as_link_required: "Войдите заново через соцсеть, чтобы писать в чат.",
  blacklisted: "Этот человек ограничил вам ответы.",
  own_content: "Это ваш комментарий.",
  already_reported: "Вы уже пожаловались на этот комментарий.",
  not_found: "Комментарий уже удалён.",
  empty_text: "Напишите текст комментария.",
  comments_unavailable: "Чат сейчас недоступен. Попробуйте позже.",
  network: "Нет связи с сервером. Проверьте интернет.",
};

/** Текст отказа сервера для человека. */
export function refusalText(err) {
  if (err?.status === 429) {
    const wait = err.retryAfter > 0 ? ` через ${err.retryAfter} с` : " чуть позже";
    return `Слишком часто. Попробуйте${wait}.`;
  }
  return REFUSALS[err?.code] || "Не получилось. Попробуйте ещё раз.";
}

/** Поле с кнопкой отправки: Enter отправляет, Shift+Enter — новая строка, высота растёт до 120 px. */
function composer(placeholder, label, onSend) {
  const box = h("div", "chat-compose");
  const area = h("textarea", "ed-textarea");
  Object.assign(area, { rows: 1, maxLength: 5000, placeholder });
  area.setAttribute("aria-label", label);
  const send = actButton("ed-iconbtn ed-iconbtn--filled", "", "Отправить");
  send.append(icon("fas fa-paper-plane"));
  const fit = () => { area.style.height = "auto"; area.style.height = `${Math.min(120, area.scrollHeight)}px`; };
  area.addEventListener("input", fit);
  area.addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); onSend(); }
  });
  send.addEventListener("click", onSend);
  box.append(area, send);
  return { box, area, send, fit };
}

/** Действия в чате; deps: backend, store(), object(), time(), guest(), gate(), confirm(opts), dialog(cls, html, opts),
 * posted(c), view(). */
export class ChatActions {
  /** Поле ввода и строка сообщений — в панели чата. */
  constructor(panel, deps) {
    this.deps = deps;
    this.notice = panel.querySelector(".chat-notice");
    this.moment = null;
    this.main = composer("", "Написать в чат серии", () => this.send());
    this.main.area.addEventListener("input", () => {
      if (!this.main.area.value.trim()) this.moment = null;
      else if (this.moment === null) this.moment = Math.floor(deps.time());
    });
    this.guestRow = h("div", "chat-guest");
    const login = actButton("ed-btn ed-btn--secondary ed-btn--sm", "", "", "Войти");
    login.addEventListener("click", () => deps.gate());
    this.guestRow.append(h("span", "", "Войдите, чтобы написать в чат"), login);
    this.menu = null;
    this._liking = new Set();
  }

  /** Поле или подсказка гостю — по тому, вошёл ли человек. */
  mountCompose(slot) {
    slot.replaceChildren(this.deps.guest() ? this.guestRow : this.main.box);
  }

  /** Подсказка «Написать на 09:41…» — минута, которая уйдёт с комментарием. */
  tickPlaceholder(t) {
    const at = this.moment ?? Math.floor(t);
    const text = `Написать на ${fmtMoment(at)}…`;
    if (this.main.area.placeholder !== text) this.main.area.placeholder = text;
  }

  /** Сообщение в панели на 5 секунд. */
  say(text, danger = true) {
    if (!this.notice) return;
    this.notice.className = `ed-note chat-notice${danger ? " ed-note--danger" : ""}`;
    this.notice.replaceChildren(icon(danger ? "fas fa-circle-exclamation" : "fas fa-check"), h("div", "", text));
    this.notice.hidden = false;
    clearTimeout(this._noticeTimer);
    this._noticeTimer = setTimeout(() => { this.notice.hidden = true; }, 5000);
  }

  /** Отказ: не вошёл — окно входа, иначе сообщение. */
  fail(err) {
    if (err?.status === 401 && err.code !== "as_link_required") this.deps.gate();
    else this.say(refusalText(err));
  }

  /** Новый корневой комментарий на минуте, где человек начал печатать. */
  async send() {
    const { area, send } = this.main;
    const text = area.value.trim();
    if (!text || send.disabled) return;
    send.disabled = true;
    try {
      const moment = this.moment ?? Math.floor(this.deps.time());
      const c = await request(this.deps.backend, "/comments", { method: "POST", body: { object: this.deps.object(), text, moment } });
      area.value = "";
      this.moment = null;
      this.main.fit();
      this.deps.posted(c);
    } catch (err) { this.fail(err); } finally { send.disabled = false; }
  }

  /** Поле ответа в ветке: «в ответ Имя ×», ответ уходит с минутой корневого. */
  openReply(slot, root, target) {
    const preview = h("div", "comment-reply-preview");
    const who = h("span", "", "в ответ ");
    who.append(h("b", "", authorName(target.author)));
    const cancel = actButton("ed-iconbtn", "", "Отменить ответ");
    cancel.append(icon("fas fa-xmark"));
    let reply;
    const submit = async () => {
      const text = reply.area.value.trim();
      if (!text || reply.send.disabled) return;
      reply.send.disabled = true;
      try {
        const body = { object: this.deps.object(), text, thread: root.id, reply_to: target.id, moment: root.moment };
        const c = await request(this.deps.backend, "/comments", { method: "POST", body });
        slot.replaceChildren();
        this.deps.posted(c);
        if (isRoot(c)) this.say("Комментарий, на который вы отвечали, удалён — ответ опубликован отдельно.", false);
      } catch (err) { this.fail(err); } finally { reply.send.disabled = false; }
    };
    reply = composer("Ваш ответ…", `Ответ ${authorName(target.author)}`, submit);
    reply.box.className = "chat-replybox";
    cancel.addEventListener("click", () => slot.replaceChildren());
    preview.append(who, cancel);
    slot.replaceChildren(preview, reply.box);
    reply.area.focus({ preventScroll: true });
  }

  /** «Нравится»: сразу на экране, число сверит событие liked; гостю — подсказка на 2,5 секунды. */
  async like(c, button) {
    if (this.deps.guest()) {
      const tip = button.closest(".ed-tip");
      tip?.classList.add("is-open");
      setTimeout(() => tip?.classList.remove("is-open"), 2500);
      return;
    }
    if (this._liking.has(c.id)) return;
    this._liking.add(c.id);
    const store = this.deps.store(), was = !!c.liked, count = c.likes_count || 0;
    store.setLikes(c.id, Math.max(0, count + (was ? -1 : 1)), !was);
    try {
      await request(this.deps.backend, `/comments/${c.id}/like`, { method: was ? "DELETE" : "PUT" });
    } catch (err) {
      store.setLikes(c.id, count, was);
      this.fail(err);
    } finally { this._liking.delete(c.id); }
  }
}

mixin(ChatActions, menuMethods);
