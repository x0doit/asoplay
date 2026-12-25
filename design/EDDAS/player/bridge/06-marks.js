/*
 * Мост плеера, часть 6 (только Kodik): своя разметка кнопок Kodik — странице (жалоба #25).
 *
 * Автор: Чепела Даниил Максимович.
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
  try {
    window.parent.postMessage({
      type: "asoplay:skips",
      own: !!(marks && marks.own),
      opening: marks ? marks.opening : null,
      ending: marks ? marks.ending : null,
      doc: String(location.href).split("#")[0],
    }, "*");
  } catch (_) {}
})();
