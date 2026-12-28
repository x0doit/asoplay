/*
 * Сборка библиотеки AsoPlayer на странице (js/vendor/asoplayer/asoplayer.js: вне git, в выкладке): грузится лениво,
 * одна на страницу, для связи с кадром библиотеки (js/player/remote.js). Сборка — один модуль без своих импортов: lazy
 * (js/shared/lazy.js) с его волной modulepreload здесь не нужен. Не загрузилась — кадр играет сам, без страницы;
 * следующий вызов попробует снова.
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
