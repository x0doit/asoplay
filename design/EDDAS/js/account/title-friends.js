/*
 * Блок «Друзья» на странице тайтла и его живые обновления: присутствие, списки друзей, дружба, удалённый аккаунт,
 * связь после обрыва.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, authConfig, _fetchJson, esc } from "./context.js";
import { TITLE_FRIENDS_MAX, TITLE_FRIEND_STATUS, TITLE_STATUS_ORDER, _friendAva } from "./friend-items.js";

// Блок «Друзья» на странице тайтла: кто смотрит его сейчас и у кого он в списках. Пусто — блок скрыт.
// Открытый тайтл один, поэтому события живого соединения раздаёт ему одна подписка на весь модуль.
export let _titleFriends = null;

/** Порядок блока «Друзья» тайтла: сначала смотрящие сейчас (now), затем по статусу (TITLE_STATUS_ORDER,
 *  без статуса — в конце), затем по имени (ru) */
function _titleFriendOrder(a, b) {
  return (b.now - a.now)
    || (TITLE_STATUS_ORDER[a.status] ?? 9) - (TITLE_STATUS_ORDER[b.status] ?? 9)
    || a.name.localeCompare(b.name, "ru");
}

/** Вход закрыт: блок «Друзья» страницы тайтла (имена и статусы друзей) — не для гостя; убрать сразу, а не ждать
 *  перестройки страницы (её откладывает играющее видео) */
export function _dropTitleFriends() {
  _titleFriends = null;
  const box = document.querySelector("#avTitleFriends");
  if (box) { box.hidden = true; box.innerHTML = ""; }
}

/** Блок «Друзья» на странице тайтла (вошедшему, когда вход — через соцсеть): друзья, у кого тайтл в списках, — со
 *  статусом из списка, и кто смотрит его сейчас на AsoPlay — живьём по присутствию; удаливший аккаунт уходит.
 *  alive() — страница тайтла ещё открыта */
export async function renderTitleFriends(malId, alive) {
  const box = document.querySelector("#avTitleFriends");
  if (!box || !ctx.state.user || !authConfig.as_login) return;
  let items = [];
  let total = 0;
  const paint = () => {
    const shown = items.slice(0, TITLE_FRIENDS_MAX);
    box.hidden = !shown.length;
    box.innerHTML = shown.length ? `
      <div class="ed-panel__head"><span id="avTitleFriendsHead">Друзья</span>${total > shown.length ? `<span class="ep-count">${total}</span>` : ""}</div>
      <div class="ed-panel__body">
        <ul class="title-friends__list">
          ${shown.map(f => `
            <li><a class="title-friend" href="${esc(f.profile_path)}">
              ${_friendAva({ ...f, on_asoplay: !!f.now, social: null })}
              <span class="title-friend__text"><span class="title-friend__name">${esc(f.name)}</span><span class="title-friend__status${f.now ? " is-client" : ""}">${f.now ? "Смотрит сейчас" : esc(TITLE_FRIEND_STATUS[f.status] || "")}</span></span>
            </a></li>`).join("")}
        </ul>
      </div>` : "";
  };
  const load = async () => {
    let data;
    try { data = await _fetchJson(`/account/friends/title/${malId}`); } catch (_) { return; }
    if (_titleFriends !== view || !alive() || !box.isConnected) return;  // вход закрыт или страница другая
    items = data?.items || [];
    total = data?.total || items.length;
    paint();
  };
  const view = {
    // Друг начал смотреть этот тайтл — появляется с «Смотрит сейчас»; перестал — остаётся, если тайтл
    // у него в списках
    presence(ev) {
      if (_titleFriends !== view) return;
      if (!alive() || !box.isConnected) { _titleFriends = null; return; }
      const uid = ev?.user?.id;
      if (!uid) return;
      const now = !!(ev.on_asoplay && ev.watching?.mal_id === malId);
      const i = items.findIndex(f => f.id === uid);
      if (i >= 0) {
        if (items[i].now === now) return;
        items[i].now = now;
        if (!now && !items[i].status) { items.splice(i, 1); total = Math.max(0, total - 1); }
      } else if (now) {
        items.push({ ...ev.user, now: true, status: null });
        total += 1;
      } else {
        return;
      }
      items.sort(_titleFriendOrder);
      paint();
    },
    // Списки друга сменились (av:friend-lists): он в блоке — новый статус этого тайтла, а статус снят и он не смотрит
    // сейчас — уходит; его нет в блоке, а тайтл у него в списках — блок перечитывается (имя и аватар — у сервера).
    // Скрыл списки (hidden) — его статусы уходят, «Смотрит сейчас» остаётся; снял скрытие — блок перечитывается
    lists(ev) {
      if (_titleFriends !== view) return;
      if (!alive() || !box.isConnected) { _titleFriends = null; return; }
      if (ev?.hidden === false) { load(); return; }
      const uid = ev?.user_id;
      const entry = ev?.hidden ? { status: null } : (ev?.items || []).find(it => it.mal_id === malId);
      if (!uid || !entry) return;
      const status = entry.status || null;
      const i = items.findIndex(f => f.id === uid);
      if (i < 0) { if (status) load(); return; }
      if (items[i].status === status) return;
      if (status || items[i].now) items[i].status = status;
      else { items.splice(i, 1); total = Math.max(0, total - 1); }
      items.sort(_titleFriendOrder);
      paint();
    },
    // Связь вернулась после обрыва (av:resync) — кадры за обрыв не дошли; или изменилась дружба (av:friendship):
    // новый друг, удалённый из друзей. Блок перечитывается один раз
    reread() {
      if (_titleFriends !== view) return;
      if (!alive() || !box.isConnected) { _titleFriends = null; return; }
      load();
    },
    // Друг сам удалил аккаунт — его списков больше не видно: из блока он уходит
    deleted(uid) {
      if (_titleFriends !== view) return;
      if (!alive() || !box.isConnected) { _titleFriends = null; return; }
      const i = items.findIndex(f => f.id === uid);
      if (i < 0) return;
      items.splice(i, 1);
      total = Math.max(0, total - 1);
      paint();
    },
  };
  _titleFriends = view;
  await load();
}
