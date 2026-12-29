/*
 * Переходы: номер перехода (routeVersion) — по нему страница, которая ещё ждёт данных, узнаёт, что с неё ушли, —
 * nav, переход по пути приложения, и onHistory, «Назад» и «вперёд» браузера. Роутер живёт в app/router.js, а сюда его
 * ставит вход (app.js) через setRouter: так nav зовёт роутер, не импортируя его, — app/router.js сам берёт отсюда nav,
 * nextRoute и onHistory.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

// Номер перехода: растёт с каждым запуском роутера (nextRoute)
export let routeVersion = 0;
// Роутер (app/router.js) — его ставит вход через setRouter до первого перехода
let onRoute = () => {};
// Путь со строкой запроса, который роутер рисовал последним (nextRoute): по нему onHistory узнаёт шаг только по «#…»
let drawn = null;

/** Новый переход: номер растёт, и страница, которая ждала данных при прежнем номере, свой результат уже не рисует;
 *  путь со строкой запроса запоминается для onHistory */
export function nextRoute() {
  routeVersion++;
  drawn = location.pathname + location.search;
}

/** «Назад» и «вперёд» браузера (popstate): сменилась только часть после «#» (якорь, «Перейти к содержимому») — та же
 *  страница, роутер её не перерисовывает и прокрутку не трогает; иначе — роутер */
export function onHistory() {
  if (location.pathname + location.search !== drawn) onRoute();
}

/** Роутер приложения для nav — его ставит вход (app.js) до первого перехода */
export function setRouter(fn) {
  onRoute = fn;
}

/** Переход по пути приложения: не строка — ничего; старый адрес «#/…» — путём, без «/» в начале — с ним; тот же
 *  адрес, что сейчас (вместе с «#…»), — роутер заново без записи в истории, иначе — запись в истории и роутер: со
 *  страницы с «#…» ссылка на неё же без «#…» ведёт наверх, а «Назад» — обратно к разделу. replace — переход,
 *  который делает сам сайт, а не человек (старый адрес, вход для гостя, шаг после входа, случайный тайтл): запись
 *  заменяется, и «Назад» не возвращает на адрес, с которого сайт снова увёл бы вперёд */
export function nav(to, { replace = false } = {}) {
  if (typeof to !== "string") return;
  if (to.startsWith("#/")) to = to.slice(1);          // legacy hash → pathname
  if (!to.startsWith("/")) to = "/" + to;
  const current = location.pathname + location.search + (location.hash || "");
  if (to === current) { onRoute(); return; }
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  onRoute();
}
