/*
 * Части класса из соседних модулей: объекты методов ложатся на прототип, как методы самого класса, — не
 * перечисляются, переписываются и удаляются; имя, которое уже есть на прототипе, — ошибка при загрузке модуля.
 * Так большой класс делится без обёрток: тела методов переезжают байт в байт (чат серии — js/chat/episode-chat.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

/** Методы частей parts — на прототип класса target; имя, которое уже есть на прототипе, — ошибка */
export function mixin(target, ...parts) {
  for (const part of parts) {
    for (const [name, desc] of Object.entries(Object.getOwnPropertyDescriptors(part))) {
      if (Object.prototype.hasOwnProperty.call(target.prototype, name)) throw new Error(`${target.name}.${name} twice`);
      Object.defineProperty(target.prototype, name, { ...desc, enumerable: false });
    }
  }
}
