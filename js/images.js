// AsoPlay — proprietary. (c) Chepela Daniel Maximovich (x0doit, https://crazydev.pro/).
// All rights reserved. See /COPYRIGHT for full terms.
//
// Картинки с чужих хостов (обложки MAL, AniList, Shikimori…) — с нашего адреса: /proxy/img сайта отдаёт их из своего
// хранилища с годовым кешем браузера. Правила приходят с состоянием сервера — при загрузке (/health) и по живому
// соединению (av:status): img_hosts — хосты, которые принимает /proxy/img (каталог и список хостов панели Anime
// Social). Сервер недоступен или хост не из списка — адрес как есть, напрямую. VPN-мост сервера здесь ни при чём.
//
// Запасной путь: картинка через прокси не загрузилась (сервер её не достал, предел промахов посетителя) — один повтор
// напрямую. Повтор перехватывает ошибку раньше обработчиков самой картинки (onerror в разметке), чтобы они не убрали
// её до повтора; не вышло и напрямую — они срабатывают как обычно.
// На прокси идут только адреса, которые /proxy/img примет (как url_refusal на сервере); остальные — напрямую.

const OLD_MEMORY_KEY = "av_img_proxy";  // память прежней схемы «этот хост — через прокси»: больше не нужна

const rules = { backend: "", available: false, imgHosts: [] };

const hostList = list =>
  (Array.isArray(list) ? list.filter(h => typeof h === "string" && h).map(h => h.toLowerCase()) : null);
const listed = (host, list) => list.some(h => host === h || host.endsWith("." + h));
const proxyPrefix = () => `${rules.backend}/proxy/img?url=`;

// Хост адреса, который /proxy/img примет: http или https, без логина, порт обычный, хост из a-z, 0-9, точки
// и дефиса; иначе пусто — такой адрес остаётся напрямую.
function hostOf(u) {
  if (!/^https?:\/\//i.test(u || "")) return "";
  // URL раскрывает %2e в хосте, а сервер смотрит на адрес как есть: такие адреса — напрямую
  if (/[%@\\]/.test(u.replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0])) return "";
  let parsed;
  try { parsed = new URL(u); } catch (_) { return ""; }
  if (parsed.username || parsed.password || !["", "80", "443"].includes(parsed.port)) return "";
  const host = parsed.hostname.replace(/\.$/, "");
  return /^[a-z0-9.-]+$/.test(host) ? host : "";
}

// Правила из состояния сервера; списка нет в кадре — прежний остаётся.
export function configure({ backend, available, imgHosts } = {}) {
  if (typeof backend === "string") rules.backend = backend.replace(/\/+$/, "");
  rules.available = !!available;
  rules.imgHosts = hostList(imgHosts) || rules.imgHosts;
}

// Адрес картинки для src: хост из списка и сервер на месте — через прокси, иначе как есть.
export function url(u) {
  if (!u) return "";
  const host = hostOf(u);
  return rules.available && host && listed(host, rules.imgHosts) ? proxyPrefix() + encodeURIComponent(u) : u;
}

// Прямой адрес картинки, которая шла через прокси и напрямую ещё не повторялась; иначе пусто.
function direct(img) {
  const src = img.getAttribute("src") || "";
  if (img.dataset.avDirect || !src.startsWith(proxyPrefix())) return "";
  try {
    const original = decodeURIComponent(src.slice(proxyPrefix().length));
    return hostOf(original) ? original : "";
  } catch (_) {
    return "";
  }
}

// Перехват ошибок картинок: через прокси не вышло — один повтор напрямую; один раз на документ.
export function install(doc = document) {
  if (doc.documentElement.dataset.avImages) return;
  doc.documentElement.dataset.avImages = "1";
  try { localStorage.removeItem(OLD_MEMORY_KEY); } catch (_) { /* без localStorage стирать нечего */ }
  doc.addEventListener("error", (e) => {
    const img = e.target;
    const original = img instanceof HTMLImageElement ? direct(img) : "";
    if (!original) return;
    img.dataset.avDirect = "1";
    e.stopPropagation();
    img.setAttribute("src", original);
  }, true);
}
