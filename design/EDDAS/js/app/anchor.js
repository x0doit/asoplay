/*
 * Якоря «#…»: окно — к элементу с этим id так, чтобы он стоял под шапкой, а не под ней. Нажатие на ссылку «#…» этой
 * страницы (anchorClick, его зовёт обработчик ссылок в app/router.js) — запись истории и окно к разделу; страница
 * открыта с «#…» или на неё вернулись «Назад» — окно к разделу после отрисовки (toAnchor, js/app/site-page.js).
 * «Назад» и «вперёд», сменившие только «#…», страницу не перерисовывают (onHistory в app/route.js).
 * Окно ставит скрипт, а не браузер: при переходе браузера к якорю Chrome шлёт popstate до прокрутки, а Safari после,
 * и отступ под шапку (scroll-margin-top) Safari 14 при таком переходе не учитывает.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

// Между нижним краем шапки и верхом раздела, px
const GAP = 16;

/** Элемент из части адреса после «#»: по id, %-кодирование раскрыто (битое — как есть). Пусто, «#» и старый адрес
 *  «#/путь» — null */
export function anchorTarget(hash) {
  if (!hash || hash.length < 2 || hash.startsWith("#/")) return null;
  let id = hash.slice(1);
  try { id = decodeURIComponent(id); } catch (_) {}
  return document.getElementById(id);
}

/** Окно — к элементу из hash (по умолчанию — из адреса): верх элемента под шапкой с отступом GAP, без анимации.
 *  Элемента нет — окно не двигается, ответ false */
export function toAnchor(hash = location.hash) {
  const el = anchorTarget(hash);
  if (!el) return false;
  const header = document.querySelector(".app-header");
  const under = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
  const top = el.getBoundingClientRect().top + window.scrollY - under - GAP;
  window.scrollTo({ top: Math.max(0, Math.round(top)), behavior: "instant" });
  return true;
}

/** Нажатие на ссылку href «#…» этой страницы. Такого элемента нет — решает браузер. Есть — новый «#…» в адресе новой
 *  записью истории (тот же — без записи) и окно к разделу; элемент, который принимает фокус (tabindex, как у
 *  #main-content из «Перейти к содержимому»), получает его без прокрутки */
export function anchorClick(e, href) {
  const el = anchorTarget(href);
  if (!el) return;
  e.preventDefault();
  if (href !== location.hash) history.pushState(null, "", href);
  toAnchor(href);
  if (el.hasAttribute("tabindex")) el.focus({ preventScroll: true });
}
