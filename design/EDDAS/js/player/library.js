/*
 * Сборка библиотеки AsoPlayer на странице (js/vendor/asoplayer/asoplayer.js: вне git, в выкладке): грузится лениво,
 * одна на страницу, — связь с кадром библиотеки (js/player/remote.js) и клавиши страницы (AsoPlayer.keys). Сборка —
 * один модуль без своих импортов: lazy (js/shared/lazy.js) с его волной modulepreload здесь не нужен. Не
 * загрузилась — кадр играет сам, без страницы и её клавиш; следующий вызов попробует снова.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

let libraryLoading = null;

/** AsoPlayer из сборки или null — не загрузилась (тогда следующий вызов попробует снова) */
export function asoPlayer() {
  if (!libraryLoading) {
    libraryLoading = import("../vendor/asoplayer/asoplayer.js").then((mod) => mod.AsoPlayer || null, () => null)
      .then((found) => {
        if (!found) libraryLoading = null;
        return found;
      });
  }
  return libraryLoading;
}

/** Клавиши страницы — AsoPlayer.keys (options — его: target, playing, fullscreen, box), когда библиотека
 *  загрузится; плеер ушёл раньше или библиотеки нет — клавиш нет (с фокусом в кадре их ловит он сам). Ответ —
 *  отписка */
export function libraryKeys(player, options) {
  let off = null, gone = false;
  asoPlayer().then((AsoPlayer) => {
    if (AsoPlayer && !gone && !player.destroyed) off = AsoPlayer.keys(options);
  });
  return () => {
    gone = true;
    if (off) off();
  };
}
