/*
 * Подписки слоя аккаунта на события страницы и живого соединения: десять прежних — в порядке прежнего account.js, и в
 * конце три для своих настроек, оценок, озвучек и прогресса во всех вкладках (account/live-prefs.js,
 * account/live-personal.js).
 * Модули профиля и настроек — ленивые (account/lazy-views.js): их берёт import(), только когда их страница на экране,
 * а после загрузки она заново проверяется — пока модуль шёл, страницу могли сменить.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx } from "./context.js";
import { _storeListEntry, onListUpdated } from "./live-lists.js";
import { _progressQueues } from "./progress.js";
import { _titleFriends } from "./title-friends.js";
import { renderHeader } from "./header.js";
import { _sessionEnded } from "./session.js";
import { lazy } from "../shared/lazy.js";
import { applyPrefs, rereadPrefs } from "./live-prefs.js";
import { applyPersonal, rereadPersonal } from "./live-personal.js";

document.addEventListener("av:session-ended", (e) => _sessionEnded(e.detail?.reason || ""));
document.addEventListener("av:hello", (e) => { if (e.detail?.user_id === null) _sessionEnded(""); });

// Имя, адрес страницы или аватар сменились в соцсети (кадр me): шапка и «Настройки → Аккаунт» — сразу
document.addEventListener("av:me", (e) => {
  const user = e.detail?.user;
  if (!ctx?.state.user || !user || user.id !== ctx.state.user.id) return;
  ctx.state.user = user;
  renderHeader();
  const kv = document.querySelector("#avSetAccountKv");
  if (!kv) return;  // «Настроек» на экране нет — и модуль не нужен
  lazy("./settings.js", import.meta.url, () => import("./settings.js"), { background: true, still: () => kv.isConnected })
    .then((m) => { if (m) kv.innerHTML = m._accountKv(user); });
});
window.addEventListener("av:list-updated", onListUpdated);

// Записи списков сменились (кадр «lists» по /ws: правило 30 дней, досмотр по каталогу, авто-правила прогресса, «не
// смотрел» и ручные смены статуса и избранного — в любой вкладке, и в этой): store и производный state.favorites
// обновляются, а открытые страницы перекрашивают список так же, как после события плеера. Без статуса и не в
// избранном — записи больше нет: «не смотрел» снял статус, который ставил сам, или тайтл убрали из списков
document.addEventListener("av:lists", (e) => {
  if (!ctx?.state.user) return;
  ctx.state.lists = ctx.state.lists || {};
  ctx.state.favorites = ctx.state.favorites || {};
  for (const entry of e.detail?.items || []) {
    if (!entry?.mal_id) continue;
    const key = String(entry.mal_id);
    if (!entry.status && !entry.is_favorite) delete ctx.state.lists[key];
    else ctx.state.lists[key] = _storeListEntry(entry, ctx.state.lists[key]);
    const v = ctx.state.lists[key];
    if (v?.is_favorite) ctx.state.favorites[key] = { at: v.at, title: v.title, cover: v.cover };
    else delete ctx.state.favorites[key];
    window.dispatchEvent(new CustomEvent("av:list-updated", {
      detail: { mal_id: Number(entry.mal_id), applied: [entry.status], entry: ctx.state.lists[key] || null },
    }));
  }
});

// Flush on tab close so the last 0-8 s of progress doesn't vanish.
window.addEventListener("beforeunload", () => {
  for (const [key, q] of _progressQueues.entries()) {
    clearTimeout(q.timer);
    // We can't await in beforeunload — fire-and-forget via keepalive.
    try {
      const w = ctx?.state?.watch?.[key];
      if (!w) continue;
      fetch(`${ctx.backendUrl}/account/progress/${key}`, {
        method: "PUT",
        credentials: "include",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          episode_num: w.ep,
          seconds: w.time,
          duration: w.duration,
          title: w.title || "",
          poster_url: w.cover || "",
          episodes_total: w.total || 0,
        }),
      });
    } catch (_) {}
  }
});

document.addEventListener("av:presence", (e) => _titleFriends?.presence(e.detail));
document.addEventListener("av:friend-deleted", (e) => _titleFriends?.deleted(e.detail?.user_id));
document.addEventListener("visibilitychange", () => _titleFriends?.visible());
document.addEventListener("av:friend-deleted", (e) => {
  const onProfile = () => !!document.querySelector(".profile-page");
  if (!onProfile()) return;  // профиля на экране нет — и модуль не нужен
  lazy("./profile.js", import.meta.url, () => import("./profile.js"), { background: true, still: onProfile }).then((m) => {
    const shown = m?._profileShown;
    if (shown && shown.id === e.detail?.user_id) m.viewProfile(shown.handle, { lists: shown.lists });
  });
});

// Свои настройки, приватность или любимая озвучка сменились (кадр «settings»; приходит и вкладке, что сменила)
document.addEventListener("av:settings", (e) => applyPrefs(e.detail));
// Своя оценка, озвучка, выбранная на тайтле, или прогресс сменились (кадр «personal»; приходит и вкладке, что сменила)
document.addEventListener("av:personal", (e) => applyPersonal(e.detail));
// Связь вернулась после обрыва: кадры за обрыв не дошли — настройки, оценки, озвучки и история перечитываются; при
// первом подключении — нет
let linkWasUp = false, linkDropped = false;
document.addEventListener("av:link", (e) => {
  if (!e.detail?.up) { linkDropped = linkWasUp; return; }
  if (linkDropped) { rereadPrefs(); rereadPersonal(); }
  linkWasUp = true;
  linkDropped = false;
});
