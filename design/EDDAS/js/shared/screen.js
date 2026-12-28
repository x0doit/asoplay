/*
 * Что раскрыто на весь экран. Где браузер раскрывает на весь экран только само видео, а блок страницы — нет (Safari
 * на iPhone; сенсорный экран без Fullscreen API у элементов), карточка плеера встаёт поверх страницы своим экраном:
 * во всё окно, с нашими кнопками, полосками и чатом серии, как во весь экран (класс is-own-screen,
 * css/chat/06-own-screen.css, и is-fullscreen — по нему кнопки AsoPlayer.skips, js/player/skip.js, видят полный
 * экран); родной экран видео — запасной, кнопкой кадра «Плеер iPhone». Части страницы спрашивают не
 * document.fullscreenElement, а screenElement(), и слушают onScreenChange — оба пути.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

const EVENT = "av:own-screen";
let card = null;  // карточка на своём экране

/** Свой экран вместо полного: блок страницы браузер на весь экран не раскрывает, а экран сенсорный. */
export function ownScreenOnly() {
  return typeof document.documentElement.requestFullscreen !== "function"
    && window.matchMedia("(pointer: coarse)").matches;
}

/** Раскрытое на весь экран — настоящим полным экраном или своим; ничего — null. */
export function screenElement() {
  return document.fullscreenElement || card;
}

/** Карточка на своём экране — она, иначе null. */
export function ownScreen() {
  return card;
}

/** Карточку — на свой экран: страница под ней не листается. Уже на нём — ничего. */
export function enterOwnScreen(box) {
  if (!box || card === box) return;
  card?.classList.remove("is-own-screen", "is-fullscreen");
  card = box;
  card.classList.add("is-own-screen", "is-fullscreen");
  document.documentElement.classList.add("own-screen-open");
  document.dispatchEvent(new Event(EVENT));
}

/** Свой экран — обратно в страницу. Его нет — ничего. */
export function exitOwnScreen() {
  if (!card) return;
  card.classList.remove("is-own-screen", "is-fullscreen");
  card = null;
  document.documentElement.classList.remove("own-screen-open");
  document.dispatchEvent(new Event(EVENT));
}

/** Слушать смену полного и своего экрана; возвращает отписку. */
export function onScreenChange(fn) {
  document.addEventListener("fullscreenchange", fn);
  document.addEventListener(EVENT, fn);
  return () => {
    document.removeEventListener("fullscreenchange", fn);
    document.removeEventListener(EVENT, fn);
  };
}
