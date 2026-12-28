/*
 * Подписки слоя аккаунта на события страницы и живого соединения: прежние — в порядке прежнего account.js, затем свои
 * настройки, оценки, озвучки и прогресс во всех вкладках (account/live-prefs.js, account/live-personal.js) и в конце
 * догрузка после обрыва связи: перечитывание и событие av:resync для разделов на экране.
 * Модули профиля и настроек — ленивые (account/lazy-views.js): их берёт import(), только когда их страница на экране,
 * а после загрузки она заново проверяется — пока модуль шёл, страницу могли сменить.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson } from "./context.js";
import { applyLists, onListUpdated, rereadLists } from "./live-lists.js";
import { _progressQueues } from "./progress.js";
import { _titleFriends } from "./title-friends.js";
import { renderHeader } from "./header.js";
import { _sessionEnded } from "./session.js";
import { lazy } from "../shared/lazy.js";
import { applyPrefs, rereadPrefs } from "./live-prefs.js";
import { applyPersonal, rereadPersonal } from "./live-personal.js";

document.addEventListener("av:session-ended", (e) => _sessionEnded(e.detail?.reason || ""));
document.addEventListener("av:hello", (e) => { if (e.detail?.user_id === null) _sessionEnded(""); });

/** Имя, адрес страницы или аватар человека сменились в соцсети (кадр me или перечитывание после обрыва): шапка и
 *  «Настройки → Аккаунт» — сразу; запись другого человека — ничего */
function applyMe(user) {
  if (!ctx?.state.user || !user || user.id !== ctx.state.user.id) return;
  ctx.state.user = user;
  renderHeader();
  const kv = document.querySelector("#avSetAccountKv");
  if (!kv) return;  // «Настроек» на экране нет — и модуль не нужен
  lazy("./settings.js", import.meta.url, () => import("./settings.js"), { background: true, still: () => kv.isConnected })
    .then((m) => { if (m) kv.innerHTML = m._accountKv(user); });
}

/** После обрыва связи кадр me мог не дойти: GET /auth/me; вход подтверждён, человек тот же, а его запись другая —
 *  как по кадру. Не вошёл, проверить нельзя или за время ответа вышел — ничего: выход решает hello */
async function rereadMe() {
  const was = ctx?.state.user;
  if (!was) return;
  const r = await _fetchJson("/auth/me").catch(() => null);
  const user = r?.authenticated ? r.user : null, now = ctx.state.user;
  if (!user || user.id !== was.id || now?.id !== was.id) return;
  if (Object.keys({ ...now, ...user }).every((k) => JSON.stringify(now[k]) === JSON.stringify(user[k]))) return;
  applyMe(user);
}

document.addEventListener("av:me", (e) => applyMe(e.detail?.user));
window.addEventListener("av:list-updated", onListUpdated);
// Записи списков сменились (кадр «lists»: правило 30 дней, досмотр по каталогу, правила прогресса, «не смотрел» и
// ручные смены статуса и избранного — в любой вкладке, и в этой): store и экран — account/live-lists.js
document.addEventListener("av:lists", (e) => applyLists(e.detail?.items));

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
document.addEventListener("av:friend-lists", (e) => _titleFriends?.lists(e.detail));
document.addEventListener("av:friendship", () => _titleFriends?.reread());
document.addEventListener("av:resync", () => _titleFriends?.reread());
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
// Связь вернулась после обрыва: кадры за обрыв не дошли — настройки, оценки, озвучки, история, списки и своя запись
// перечитываются, а разделы на экране (блок «Друзья» тайтла, «Друзья») узнают это по av:resync, как по
// RealtimeOnResync на сайте соцсети; при первом подключении, входе и выходе — нет
let linkWasUp = false, linkDropped = false;
document.addEventListener("av:link", (e) => {
  if (!e.detail?.up) { linkDropped = linkWasUp; return; }
  if (linkDropped) {
    rereadPrefs(); rereadPersonal(); rereadLists(); rereadMe();
    document.dispatchEvent(new CustomEvent("av:resync"));
  }
  linkWasUp = true;
  linkDropped = false;
});
