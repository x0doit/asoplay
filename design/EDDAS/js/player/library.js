/*
 * Сборка библиотеки AsoPlayer на странице (js/vendor/asoplayer/asoplayer.js: вне git, в выкладке): грузится лениво,
 * одна на страницу, — связь с кадром библиотеки (js/player/remote.js), клавиши страницы (AsoPlayer.keys) и кнопки
 * поверх видео (AsoPlayer.skips). Сборка — один модуль без своих импортов: lazy (js/shared/lazy.js) с его волной
 * modulepreload здесь не нужен. Не загрузилась — кадр играет сам, без страницы, её клавиш и кнопок; следующий вызов
 * попробует снова.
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

/** Кнопки поверх видео — AsoPlayer.skips(box, source, options), когда библиотека загрузится. Ответ — { set(data),
 *  destroy() }: данные до загрузки запоминаются и уходят виджету, когда он появится; библиотеки нет — кнопок нет */
export function librarySkips(box, source, options) {
  let widget = null, data = null, gone = false;
  asoPlayer().then((AsoPlayer) => {
    if (!AsoPlayer || gone) return;
    widget = AsoPlayer.skips(box, source, options);
    if (data) widget.set(data);
  });
  return {
    set(given) {
      data = given;
      if (widget) widget.set(given);
    },
    destroy() {
      gone = true;
      if (widget) widget.destroy();
    },
  };
}
