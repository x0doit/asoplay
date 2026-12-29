/*
 * Страницы сайта: /about, /rules, /privacy и /copyright. Текст рисует сервер (core/modules/site_pages.py): при первом
 * входе его разметка уже в #outlet и остаётся, переход внутри приложения берёт её из ответа сервера на тот же адрес.
 * Нового API нет. Личного вошедшего страницы не читают, поэтому роутер их не задерживает (GRIDS в router.js).
 * Нарисованная страница: адрес с «#…» — окно к разделу (app/anchor.js); в оглавлении справа подсвечен раздел, который
 * сейчас читают; экран сайта на «О сайте» по нажатию — крупно (lightbox); фото команды не загрузилось — его нет,
 * видна буква.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, errorPage, loadingBlock } from "./base.js";
import { routeVersion } from "./route.js";
import { setActiveNav } from "./home.js";
import { state, lightbox } from "./state.js";
import { anchorTarget, toAnchor } from "./anchor.js";

/** Адрес страницы сайта; в скобках — её имя */
export const SITE_PATH = /^\/(about|rules|privacy|copyright)$/;

/** Страница сайта kind. Разметка сервера этой страницы уже в #outlet — она и остаётся. Иначе «Загружаем…», затем
 *  разметка и заголовок вкладки из ответа сервера на тот же адрес; ушли, пока ждали, — ничего; сервер не ответил
 *  или ответ без разметки — страница ошибки, как у других страниц. Нарисованная страница — ready */
export async function viewSitePage(kind) {
  setActiveNav(null);
  bindOnce();
  const selector = `#outlet > [data-ssr="page:${kind}"]`;
  if (!$(selector)) {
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
  ready($(selector));
}

/** Нарисованная страница article: окно к разделу из адреса, фото команды, которые уже не загрузились, убраны,
 *  подсветка оглавления; её слушатели снимает роутер при уходе (state.current.destroy) */
function ready(article) {
  toAnchor();
  article.querySelectorAll(".team__ava img").forEach((img) => { if (img.complete && !img.naturalWidth) img.remove(); });
  state.current = { destroy: watchToc(article) };
}

/** Подсветка в оглавлении раздела, который сейчас читают: последний заголовок выше трети окна. Внизу страницы, куда
 *  последние разделы до этой линии не доходят, — раздел из адреса («#…»), если он виден, иначе последний видимый;
 *  страница без прокрутки — только раздел из адреса. Пересчёт — при прокрутке и смене размера, раз за кадр.
 *  Возвращает «перестать» */
function watchToc(article) {
  const pairs = [...article.querySelectorAll('.site-toc a[href^="#"]')]
    .map((a) => [a, anchorTarget(a.getAttribute("href"))]).filter(([, head]) => head);
  if (!pairs.length) return () => {};
  let frame = 0;
  const update = () => {
    frame = 0;
    const tops = pairs.map(([, head]) => head.getBoundingClientRect().top);
    const passed = pairs.filter((_, i) => tops[i] <= innerHeight / 3);
    const visible = pairs.filter((_, i) => tops[i] < innerHeight);
    const atEnd = window.scrollY + innerHeight >= document.documentElement.scrollHeight - 4;
    const chosen = anchorTarget(location.hash);
    let current = passed[passed.length - 1];
    if (atEnd) current = visible.find(([, head]) => head === chosen) || (window.scrollY > 0 ? visible[visible.length - 1] : current);
    pairs.forEach(([a]) => a.classList.toggle("is-current", !!current && a === current[0]));
  };
  const later = () => { if (!frame) frame = requestAnimationFrame(update); };
  window.addEventListener("scroll", later, { passive: true });
  window.addEventListener("resize", later);
  update();
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("scroll", later);
    window.removeEventListener("resize", later);
  };
}

let bound = false;
/** Слушатели document — один раз. Экран сайта по нажатию — крупно: webp 1280 px, если браузер показал webp, иначе
 *  тот же запасной jpg. Фото команды не загрузилось — его нет, видна буква под ним без значка битой картинки. Ошибка
 *  загрузки не всплывает, поэтому слушатель с перехватом (встроенных обработчиков CSP не даёт); картинку, которую
 *  js/shared/images.js в том же слушателе повторяет напрямую, он не трогает: она снова грузится */
function bindOnce() {
  if (bound) return;
  bound = true;
  document.addEventListener("click", (e) => {
    const shot = e.target.closest?.(".site-shot");
    const img = shot?.querySelector("img");
    if (!img) return;
    lightbox.open((img.currentSrc || "").includes(".webp") ? shot.dataset.full : img.getAttribute("src"));
  });
  document.addEventListener("error", (e) => {
    const img = e.target;
    if (!(img instanceof HTMLImageElement) || !img.closest(".team__ava")) return;
    setTimeout(() => { if (img.complete && !img.naturalWidth) img.remove(); });
  }, true);
}
