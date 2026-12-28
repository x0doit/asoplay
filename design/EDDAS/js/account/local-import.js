/*
 * Перенос записей этого браузера в аккаунт после входа: что лежит в localStorage и окно с
 * предложением перенести.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";
import { _hydratePersonal } from "./personal.js";

// Triggered after a successful login (and opportunistically when /my/favorites
// opens). Reads old av_favs / av_watch / av_ratings / av_dubs from this
// browser and offers to move them into the account. Per the playbook, this is
// a controlled one-shot — never the primary model for guests.
const LS_KEYS = ["av_favs", "av_watch", "av_ratings", "av_dubs", "av_autonext"];

/** Вошедшему — разовое предложение перенести старые гостевые данные из localStorage. Флаг
 *  av_import_offered_v1 ставится без вопроса, если переносить нечего или /account/import-marks
 *  уже отмечает перенос избранного или истории; иначе — полоса переноса (_showImportPrompt). */
export async function maybeOfferLocalImport() {
  if (!ctx.state.user) return;
  const flagKey = "av_import_offered_v1";
  if (localStorage.getItem(flagKey)) return;
  const blob = _collectLocalBlob();
  const total = blob.favorites.length + Object.keys(blob.watch).length
              + Object.keys(blob.ratings).length + Object.keys(blob.dub_prefs).length;
  if (total === 0) {
    localStorage.setItem(flagKey, "1");  // nothing to import, don't ask again
    return;
  }
  try {
    const marks = await _fetchJson("/account/import-marks");
    if (marks && (marks.favorites || marks.watch)) {
      localStorage.setItem(flagKey, "1");  // server already knows about this user's import
      return;
    }
  } catch (_) {}
  _showImportPrompt(blob, total, flagKey);
}

/** Тело для /account/import-localstorage из старых ключей av_favs, av_watch, av_ratings, av_dubs и
 *  av_autonext: favorites — список {mal_id, title, cover}, autonext — true, false или null. */
function _collectLocalBlob() {
  const parse = (key, fallback) => {
    try { return JSON.parse(localStorage.getItem(key) || "") ?? fallback; }
    catch { return fallback; }
  };
  const favsObj = parse("av_favs", {});
  const favorites = Object.entries(favsObj).map(([id, v]) => ({
    mal_id: Number(id),
    title: v?.title || "",
    cover: v?.cover || "",
  }));
  return {
    favorites,
    watch: parse("av_watch", {}) || {},
    ratings: parse("av_ratings", {}) || {},
    dub_prefs: parse("av_dubs", {}) || {},
    autonext: localStorage.getItem("av_autonext") === "1" ? true
            : localStorage.getItem("av_autonext") === "0" ? false : null,
  };
}

/** Полоса .import-bar в body (total — число записей): «Не переносить» — флаг flagKey и полоса убрана;
 *  «Перенести» — POST blob в /account/import-localstorage, при успехе стирает LS_KEYS, ставит флаг,
 *  перечитывает личное и через 2,5 с убирает полосу; сбой — текст ошибки и повтор. */
function _showImportPrompt(blob, total, flagKey) {
  const bar = document.createElement("div");
  bar.className = "import-bar";
  bar.setAttribute("role", "region");
  bar.setAttribute("aria-label", "Перенос данных из браузера");
  bar.innerHTML = `
    <div class="import-bar-inner">
      <div class="import-bar-text">
        В этом браузере есть записи без аккаунта: ${total}. Это избранное, история и оценки. Перенести их в аккаунт?
      </div>
      <div class="import-bar-actions">
        <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" id="avImportNo">Не переносить</button>
        <button type="button" class="ed-btn ed-btn--primary ed-btn--sm" id="avImportYes">Перенести</button>
      </div>
    </div>`;
  document.body.appendChild(bar);

  document.querySelector("#avImportNo").addEventListener("click", () => {
    localStorage.setItem(flagKey, "1");
    bar.remove();
  });
  document.querySelector("#avImportYes").addEventListener("click", async () => {
    const btn = document.querySelector("#avImportYes");
    btn.disabled = true;
    btn.textContent = "Переносим…";
    try {
      const r = await _fetchJson("/account/import-localstorage", {
        method: "POST",
        body: blob,
      });
      // Clean up only after a successful import — so user never loses data
      // on a network blip.
      for (const k of LS_KEYS) localStorage.removeItem(k);
      localStorage.setItem(flagKey, "1");
      await _hydratePersonal();
      btn.textContent = `Перенесено: ${Object.values(r.imported || {}).reduce((a, b) => a + b, 0)}`;
      setTimeout(() => bar.remove(), 2500);
    } catch (exc) {
      btn.disabled = false;
      btn.textContent = "Попробовать ещё раз";
      const msg = document.createElement("div");
      msg.className = "import-bar-error";
      msg.textContent = `Не удалось перенести записи (${exc.message}). Повторите попытку.`;
      bar.querySelector(".import-bar-inner").appendChild(msg);
    }
  });
}
