/*
 * Жалоба «Не работает» на видео: причины с сервера и окно отправки.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, esc } from "./context.js";
import { _openDialog } from "./ui.js";
import { openGate } from "./gate.js";

// Окно — как жалоба на сайте Anime Social (design/EDDAS/report/box.tpl): причина, комментарий, «Отправить жалобу».
// С жалобой уходит то, что сейчас в плеере: серия, озвучка, источник и хост плеера — модераторы в разделе
// «AsoPlay» панели видят, что именно не работает.
let _reportKinds = null;

/** Причины жалобы на видео: GET /reports/kinds, промис один на вкладку. Сбой — запасной ответ
 *  («Видео не запускается», «Другое», text_max 300), а следующий вызов спросит сервер снова. */
function _loadReportKinds() {
  if (!_reportKinds) {
    _reportKinds = _fetchJson("/reports/kinds").catch(() => {
      _reportKinds = null;
      return { kinds: [{ code: "no_video", title: "Видео не запускается" }, { code: "other", title: "Другое" }], text_max: 300 };
    });
  }
  return _reportKinds;
}

/** Окно «Что не так с видео?»: причина и комментарий вместе с report из плеера ({ malId, episode,
 *  dub, source, player }) — в POST /reports; 401 — окно входа, 429 и сбой — текст в окне, успех —
 *  «Жалоба отправлена». Причины — из /reports/kinds; гостю — сразу окно входа «report». */
export async function openVideoReport(report) {
  if (!ctx.state.user) { openGate("report"); return; }
  const { kinds, text_max: textMax = 300 } = await _loadReportKinds();
  const shown = [report.episode ? `${report.episode} серия` : "", report.dub, report.sourceName].filter(Boolean).join(" · ");
  const dialog = _openDialog("report-overlay", `
    <button type="button" class="ed-iconbtn av-dialog__close" aria-label="Закрыть" title="Закрыть" data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avReportTitle">Что не так с видео?</h2>
    <div class="report-box">
      <p class="report-box__hint">Модераторы проверят и починят. Вместе с жалобой уйдёт, что сейчас в плеере${shown ? `: ${esc(shown)}` : ""}.</p>
      <div class="report-box__reasons" role="radiogroup" aria-label="Что не так">
        ${kinds.map((k, i) => `<label class="ed-check report-box__reason"><input type="radio" name="report_reason" value="${esc(k.code)}"${i === 0 ? " checked" : ""}><span class="ed-check__text">${esc(k.title)}</span></label>`).join("")}
      </div>
      <div class="ed-field report-box__field">
        <label class="ed-field__label" for="avReportText">Комментарий</label>
        <textarea class="ed-textarea" id="avReportText" rows="3" maxlength="${Number(textMax) || 300}" placeholder="Необязательно: что именно не так"></textarea>
        <div class="ed-field__note is-error" id="avReportNote" role="alert"></div>
      </div>
    </div>
    <div class="ed-dialog__actions">
      <button type="button" class="ed-btn ed-btn--ghost" data-dialog-close>Отмена</button>
      <button type="button" class="ed-btn ed-btn--primary" id="avReportSend">Отправить жалобу</button>
    </div>`, { label: "avReportTitle" });
  const wrap = dialog.el;
  const send = wrap.querySelector("#avReportSend");
  const note = wrap.querySelector("#avReportNote");
  send.addEventListener("click", async () => {
    send.disabled = true;
    note.textContent = "";
    try {
      await _fetchJson("/reports", { method: "POST", body: {
        mal_id: report.malId, episode: report.episode || null, dub: report.dub || "", source: report.source || "",
        player: report.player || "", kind: wrap.querySelector('input[name="report_reason"]:checked')?.value || "other",
        text: wrap.querySelector("#avReportText").value,
      } });
    } catch (exc) {
      send.disabled = false;
      if (exc.status === 401) { dialog.close(); openGate("report"); return; }
      note.textContent = exc.status === 429
        ? "Слишком много жалоб за час. Попробуйте позже."
        : "Не удалось отправить жалобу. Попробуйте ещё раз.";
      return;
    }
    const panel = wrap.querySelector(".av-dialog__panel");
    panel.innerHTML = `
      <h2 class="ed-dialog__title" id="avReportTitle">Жалоба отправлена</h2>
      <p class="ed-dialog__text">Спасибо! Модераторы посмотрят, что с видео. Пока можно выбрать другую озвучку — у неё бывает другой источник.</p>
      <div class="ed-dialog__actions"><button type="button" class="ed-btn ed-btn--primary" data-dialog-close>Готово</button></div>`;
    panel.querySelector("[data-dialog-close]")?.focus({ preventScroll: true });
  });
}
