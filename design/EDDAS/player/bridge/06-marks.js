/*
 * Мост плеера, часть 6 (только Kodik): своя разметка кнопок Kodik и видна ли его кнопка «Пропустить» — странице
 * (жалоба #25).
 *
 * Автор: Чепела Даниэль Максимович.
 */
(() => {
  "use strict";
  if (!@@is_kodik_js@@ || window.parent === window) return;
  // Вызов parseSkipButton этого документа разобрал сервер (core/modules/player/kodik_marks.py): own — есть ли своя
  // разметка, опенинг и эндинг — [начало, конец] в секундах или null; вызова нет или он не разобрался — null целиком.
  // Странице — один раз, сразу: asoplay:skips с адресом этого документа без # (doc) — по нему страница берёт сообщение
  // только для текущего кадра. Опенинг Kodik показывает своей кнопкой сам; по эндингу страница ставит «Следующую
  // серию» (js/player/kodik-marks.js)
  const marks = @@skips_js@@;
  const doc = String(location.href).split("#")[0];
  try {
    window.parent.postMessage({
      type: "asoplay:skips",
      own: !!(marks && marks.own),
      opening: marks ? marks.opening : null,
      ending: marks ? marks.ending : null,
      doc,
    }, "*");
  } catch (_) {}
  // Сторож кнопки Kodik (#25 (ii)): его «Пропустить» видна, пока у .fp-skip-button класс active. Странице — при каждой
  // смене, с тем же doc (asoplay:kodik-skip {shown}): пока она видна, наша «Пропустить опенинг» скрыта
  // (js/player/skip.js). Без наблюдения — ничего: наша кнопка остаётся по своим правилам
  if (typeof MutationObserver !== "function") return;
  let shown = false;
  try {
    new MutationObserver(() => {
      const now = !!document.querySelector(".fp-skip-button.active");
      if (now === shown) return;
      shown = now;
      try { window.parent.postMessage({ type: "asoplay:kodik-skip", shown, doc }, "*"); } catch (_) {}
    }).observe(document.documentElement,
      { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  } catch (_) {}
})();
