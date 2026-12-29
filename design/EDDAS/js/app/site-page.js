/*
 * Страницы сайта: /about, /rules, /privacy и /copyright. Текст рисует сервер (core/modules/site_pages.py): при первом
 * входе его разметка уже в #outlet и остаётся, переход внутри приложения берёт её из ответа сервера на тот же адрес.
 * Нового API нет. Личного вошедшего страницы не читают, поэтому роутер их не задерживает (GRIDS в router.js).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, errorPage, loadingBlock } from "./base.js";
import { routeVersion } from "./route.js";
import { setActiveNav } from "./home.js";

/** Адрес страницы сайта; в скобках — её имя */
export const SITE_PATH = /^\/(about|rules|privacy|copyright)$/;

/** Страница сайта kind. Разметка сервера этой страницы уже в #outlet — она и остаётся. Иначе «Загружаем…», затем
 *  разметка и заголовок вкладки из ответа сервера на тот же адрес; ушли, пока ждали, — ничего; сервер не ответил
 *  или ответ без разметки — страница ошибки, как у других страниц */
export async function viewSitePage(kind) {
  setActiveNav(null);
  const selector = `#outlet > [data-ssr="page:${kind}"]`;
  if ($(selector)) return;
  const route = routeVersion;
  $("#outlet").innerHTML = loadingBlock();
  let page = null, title = "";
  try {
    const r = await fetch(`/${kind}`, { headers: { Accept: "text/html" } });
    if (r.ok) {
      const doc = new DOMParser().parseFromString(await r.text(), "text/html");
      page = doc.querySelector(selector);
      title = doc.title;
    }
  } catch (_) {}
  if (route !== routeVersion) return;
  if (!page) {
    $("#outlet").innerHTML = errorPage({
      title: "Страница временно недоступна",
      action: { href: "/", label: "На главную" },
    });
    return;
  }
  $("#outlet").replaceChildren(document.importNode(page, true));
  if (title) document.title = title;
}
