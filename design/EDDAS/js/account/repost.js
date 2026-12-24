/*
 * «Поделиться» тайтлом или серией: на своей стене Anime Social, в её диалогах и беседах — как окно «Поделиться»
 * на сайте соцсети: вкладки, выбор до max переписок, поиск, итог. Карточку ссылки, строку о тайтле и кому отправить
 * даёт сервер (GET /account/repost/targets), публикует и рассылает он же (POST /account/repost/wall и /send,
 * core/api/sections/repost.py); разметка и тексты — repost-html.js. В именах нет слова share: блокировщики рекламы
 * прячут такие элементы.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, esc, socialSiteName } from "./context.js";
import { _openDialog } from "./ui.js";
import { openGate } from "./gate.js";
import { _doneHtml, _failText, _html, _maxText, _sentText, _why } from "./repost-html.js";

let _opening = false;

/** Окно «Поделиться» для тайтла malId и серии ep (необязательно). Гостю и при 401 — окно входа «repost»; сбой
 *  загрузки — окно с причиной. Кнопки публикации неактивны, пока идёт запрос. */
export async function openRepost({ malId, ep = 0 } = {}) {
  if (!ctx.state.user) { openGate("repost"); return; }
  if (_opening) return;
  _opening = true;
  const site = socialSiteName();
  let data;
  try {
    const query = `mal_id=${Number(malId)}${ep ? `&ep=${Number(ep)}` : ""}`;
    data = await _fetchJson(`/account/repost/targets?${query}`);
  } catch (exc) {
    if (exc.status === 401) { openGate("repost"); return; }
    _openDialog("repost-dialog", `<h2 class="ed-dialog__title" id="avRepostTitle">Поделиться</h2>
      <p class="ed-dialog__text">${esc(_failText(exc, site))}</p><div class="ed-dialog__actions">
      <button type="button" class="ed-btn ed-btn--primary" data-dialog-close>Закрыть</button></div>`,
    { label: "avRepostTitle" });
    return;
  } finally { _opening = false; }
  _wire(_openDialog("repost-dialog", _html(data, ep), { label: "avRepostTitle", scroll: ".repost-box__chats" }),
    data, { mal_id: Number(malId), ep: ep ? Number(ep) : null }, site);
}

/** Обработчики окна: вкладки, «Опубликовать у себя», выбор до data.max, поиск, «Отправить»; body — mal_id и ep
 *  для запросов. Итог заменяет вкладки (_doneHtml). */
function _wire(dialog, data, body, site) {
  const box = dialog.el.querySelector(".repost-box");
  const $ = (sel) => box.querySelector(sel);
  const rows = [...box.querySelectorAll(".repost-chat")];
  const picked = () => rows.filter((b) => b.getAttribute("aria-pressed") === "true");
  const done = (text, failed, url) => {
    box.outerHTML = _doneHtml(text, failed, url);
    dialog.el.querySelector("[data-dialog-close][autofocus]")?.focus({ preventScroll: true });
  };
  // Запрос с кнопкой btn: неактивна, пока идёт; ошибка — в note (401 — окно входа), ответ — r или null
  const post = async (btn, note, path, extra) => {
    btn.disabled = true;
    note.textContent = "";
    try { return await _fetchJson(path, { method: "POST", body: { ...body, ...extra } }); } catch (exc) {
      btn.disabled = false;
      if (exc.status === 401) { dialog.close(); openGate("repost"); } else note.textContent = _failText(exc, site);
      return null;
    }
  };
  box.querySelectorAll("[data-repost-tab]").forEach((tab) => tab.addEventListener("click", () => {
    box.querySelectorAll("[data-repost-tab]").forEach((t) => {
      t.classList.toggle("is-active", t === tab);
      t.setAttribute("aria-selected", String(t === tab));
    });
    box.querySelectorAll("[data-repost-pane]").forEach((p) => {
      p.hidden = p.dataset.repostPane !== tab.dataset.repostTab;
    });
    box.querySelector(`[data-repost-pane="${tab.dataset.repostTab}"]`).querySelector("textarea, input")?.focus();
  }));
  $("#avRepostPublish").addEventListener("click", async () => {
    const r = await post($("#avRepostPublish"), $("#avRepostWallNote"), "/account/repost/wall",
      { text: $("#avRepostText").value });
    if (r) done("Запись опубликована у вас на стене", "", r.url);
  });
  if (!rows.length) return;
  const count = () => {
    const n = picked().length;
    $(".repost-box__picked").textContent =
      n ? `Выбрано: ${n} из ${data.max}` : `Выберите, кому отправить, — до ${data.max}`;
    $("#avRepostSend").disabled = !n;
  };
  count();
  rows.forEach((row) => row.addEventListener("click", () => {
    const on = row.getAttribute("aria-pressed") !== "true";
    const full = on && picked().length >= data.max;
    $("#avRepostMsgNote").textContent = full ? _maxText(data.max) : "";
    if (!full) row.setAttribute("aria-pressed", String(on));
    count();
  }));
  $("#avRepostFind").addEventListener("input", (e) => {
    const q = e.target.value.trim().toLowerCase();
    let any = false;
    rows.forEach((r) => {
      r.hidden = !(!q || r.dataset.search.includes(q) || r.getAttribute("aria-pressed") === "true");
      any ||= !r.hidden;
    });
    $(".repost-box__none").hidden = any;
  });
  $("#avRepostSend").addEventListener("click", async () => {
    const note = $("#avRepostMsgNote"), send = $("#avRepostSend");
    const names = Object.fromEntries(rows.map((b) => [b.dataset.to, b.querySelector(".repost-chat__name")
      .textContent]));
    const r = await post(send, note, "/account/repost/send",
      { to: picked().map((b) => b.dataset.to), text: $("#avRepostMsg").value });
    if (!r) return;
    const failed = r.failed.map((f) => `${names[f.to] || "Переписка"} — ${_why(f.to, f.reason, site)}`).join("; ");
    if (r.sent.length) { done(_sentText(r.sent.length), failed && `Не отправлено: ${failed}`, ""); return; }
    send.disabled = false;
    note.textContent = `Не отправлено: ${failed}`;
  });
}
