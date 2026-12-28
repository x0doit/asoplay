/*
 * Вид плеера по адресу кадра озвучки (П18): alloha, kodik, cvh или vk — те же правила, что у сервера
 * (core/functions/player_hosts.py, player_kind). По нему страница убирает озвучки выключенного вида и уходит с
 * играющей (js/player/kinds.js). Модуль без import: его берут и плеер, и проверки node.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

// Хосты видов (сами и их поддомены) — как _KIND_HOSTS сервера; CVH — по пути кадра, VK — по хосту или обёртке
const KIND_HOSTS = {
  alloha: ["alloha.yani.tv", "vkvideo.cloud", "cdn.plyr.io"],
  kodik: ["kodikplayer.com", "kodikres.com", "solodcdn.com"],
  cvh: ["cdnvideohub.com"],
};
const VK_HOSTS = ["vk.com", "vk.ru", "vkvideo.ru", "vkvideo.com"];
const VK_WRAPPERS = new Set(["iframevk.html", "iframevk"]);

const under = (host, domain) => host === domain || host.endsWith(`.${domain}`);

/** Вид плеера по адресу его кадра: alloha, kodik, cvh, vk; чужой или битый адрес — null. Те же правила, что у
 *  сервера (player_hosts.player_kind): хост строчными без точки в конце, путь без %-кодов строчными без «/» в конце;
 *  CVH — путь кончается на /iframecvh.html, VK — хост VK или обёртка iframevk(.html), остальные — по хостам. Адрес без
 *  хоста — как у сервера: хоста нет (основа .invalid не совпадёт ни с одним), путь в счёт */
export function playerKindOf(url) {
  let u;
  try { u = new URL(String(url || "").trim(), "https://base.invalid/"); } catch (_) { return null; }
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  let path = u.pathname;
  try { path = decodeURIComponent(path); } catch (_) { /* битый %-код — путь как есть */ }
  path = path.toLowerCase().replace(/\/+$/, "");
  if (path.endsWith("/iframecvh.html")) return "cvh";
  if (VK_HOSTS.some(d => under(host, d)) || VK_WRAPPERS.has(path.split("/").pop())) return "vk";
  for (const [kind, domains] of Object.entries(KIND_HOSTS)) if (domains.some(d => under(host, d))) return kind;
  return null;
}
