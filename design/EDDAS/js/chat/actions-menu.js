/*
 * Чат серии, меню «Ещё» у комментария и два его действия — методы ChatActions (js/chat/actions.js), на его прототип
 * их кладёт js/shared/mixin.js: открыть меню у кнопки и закрыть, удалить свой (корневой — вместе с веткой) и
 * пожаловаться с причиной из списка соцсети.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
import { request } from "./api.js";
import { h, icon } from "./dom.js";
import { screenElement } from "../shared/screen.js";

const REASONS = [["spam", "Спам"], ["insult", "Оскорбление"], ["adult", "Для взрослых"], ["violence", "Насилие"],
  ["fraud", "Мошенничество"], ["other", "Другое"]];

export const menuMethods = {
  /** Меню «Ещё» у комментария: удалить свой, пожаловаться. Правый край — у края кнопки (по left: справа жёлоб). */
  openMenu(c, button, root) {
    this.closeMenu();
    const menu = h("div", "ed-menu chat-menu");
    menu.setAttribute("role", "menu");
    const item = (text, cls, run) => {
      const it = h("div", `ed-menu__item${cls}`);
      it.setAttribute("role", "menuitem");
      it.tabIndex = 0;
      it.append(icon(cls ? "fas fa-trash" : "fas fa-flag"), document.createTextNode(text));
      const go = () => { button.focus({ preventScroll: true }); this.closeMenu(); run(); };
      it.addEventListener("click", go);
      it.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
      menu.append(it);
    };
    if (c.can?.delete) item("Удалить", " is-danger", () => this.remove(c, root));
    if (c.can?.report) item("Пожаловаться", "", () => this.report(c));
    const r = button.getBoundingClientRect();
    menu.style.top = `${Math.min(r.bottom + 4, innerHeight - 120)}px`;
    // Во весь экран видно только раскрытое — меню кладётся туда (кадр плеера тут не годится: его содержимое — не наше)
    const fs = screenElement();
    (fs && fs.tagName !== "IFRAME" ? fs : document.body).append(menu);
    menu.style.left = `${Math.max(8, r.right - menu.offsetWidth)}px`;
    button.setAttribute("aria-expanded", "true");
    const outside = e => { if (!menu.contains(e.target) && e.target !== button) this.closeMenu(); };
    const key = e => { if (e.key === "Escape") { this.closeMenu(); button.focus({ preventScroll: true }); } };
    setTimeout(() => document.addEventListener("pointerdown", outside, true), 0);
    document.addEventListener("keydown", key);
    this.menu = { menu, button, outside, key };
    menu.querySelector(".ed-menu__item")?.focus({ preventScroll: true });
  },

  /** Закрыть открытое меню. */
  closeMenu() {
    if (!this.menu) return;
    const { menu, button, outside, key } = this.menu;
    this.menu = null;
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", key);
    button.setAttribute("aria-expanded", "false");
    menu.remove();
  },

  /** Удалить свой: корневой — вместе с веткой. */
  remove(c, root) {
    this.deps.confirm({
      title: "Удалить комментарий?",
      body: root ? "Ответ исчезнет из ветки у всех." : "Комментарий и ответы в его ветке исчезнут у всех.",
      countdownSec: 2,
      yesLabel: "Удалить",
      onConfirm: async () => {
        try {
          await request(this.deps.backend, `/comments/${c.id}`, { method: "DELETE" });
          this.deps.store().remove(c.id);
        } catch (err) { this.fail(err); }
      },
    });
  },

  /** Жалоба: причина из списка соцсети и необязательная приписка до 300 знаков. */
  report(c) {
    const options = REASONS.map(([value, text], i) => `<label class="ed-check"><input type="radio" name="chatReason" value="${value}"${i ? "" : " checked"}><span class="ed-check__text">${text}</span></label>`).join("");
    const dialog = this.deps.dialog("chat-report", `
      <h2 class="ed-dialog__title" id="avChatReportTitle">Пожаловаться на комментарий</h2>
      <div class="chat-report__reasons" role="radiogroup" aria-labelledby="avChatReportTitle">${options}</div>
      <textarea class="ed-textarea chat-report__note" maxlength="300" rows="2" placeholder="Что не так (необязательно)" aria-label="Что не так"></textarea>
      <div class="ed-dialog__actions">
        <button type="button" class="ed-btn ed-btn--ghost" data-dialog-close>Отмена</button>
        <button type="button" class="ed-btn ed-btn--primary" data-send>Отправить</button>
      </div>`, { label: "avChatReportTitle" });
    const sendBtn = dialog.el.querySelector("[data-send]");
    sendBtn.addEventListener("click", async () => {
      sendBtn.disabled = true;
      const reason = dialog.el.querySelector("input[name=chatReason]:checked")?.value || "other";
      const comment = dialog.el.querySelector(".chat-report__note").value.trim();
      try {
        await request(this.deps.backend, `/comments/${c.id}/report`, { method: "POST", body: { reason, comment } });
        dialog.close();
        this.say("Жалоба отправлена модераторам.", false);
      } catch (err) {
        dialog.close();
        this.fail(err);
      }
    });
  },
};
