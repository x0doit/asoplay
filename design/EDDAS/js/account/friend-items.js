/*
 * Друзья — общее для блоков и страниц: свежесть, пределы и порядок, присутствие (в сети, на AsoPlay,
 * смотрит), аватар с точкой, подпись, метка удалённого аккаунта и строка друга.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { socialSiteName, esc } from "./context.js";
import { _ago } from "./ui.js";

// Как страница «Друзья» в Anime Social (design/EDDAS/friends): вкладки и поиск в карточке, у друга — «Написать»
// и меню «⋯», сбоку — что друзья смотрят сейчас. Список и присутствие в соцсети приходят из Anime Social по её
// сессии (server/presence.py), кто на AsoPlay и что смотрит — с этого сервера. Дальше строки меняются по событиям
// живого соединения (av:presence, js/shared/realtime.js); статусы в соцсети обновляются, когда вкладка снова на экране.
export const FRIENDS_STALE = 60_000;
export const TITLE_FRIENDS_MAX = 30;
export const TITLE_FRIEND_STATUS = {
  watching: "Смотрит", completed: "Просмотрено", planned: "В планах", postponed: "Отложено", dropped: "Брошено",
};
export const TITLE_STATUS_ORDER = { watching: 0, completed: 1, postponed: 2, planned: 3, dropped: 4 };

export const _friendOnline = f => !!(f.on_asoplay || f.social);

/** Где человек в сети — как presence_kind у Anime Social: on — в соцсети (сайт или приложение), client — только на
 *  AsoPlay, both — и там и там, off — нигде */
function _presenceKind(f) {
  return f.on_asoplay ? (f.social ? "both" : "client") : (f.social ? "on" : "off");
}

// Точка «в сети» цветами Anime Social: зелёная, фиолетовая или из двух половин — с её же подсказками
const PRESENCE_DOTS = {
  on: ["", "в сети"],
  client: [" is-client", "онлайн на AsoPlay"],
  both: [" is-both", "в сети и на AsoPlay"],
};

/** Точка «в сети» (.ed-ava__dot) по _presenceKind(f) с классом и подсказкой из PRESENCE_DOTS;
 *  нигде не в сети — пустая строка */
function _presenceDot(f) {
  const dot = PRESENCE_DOTS[_presenceKind(f)];
  return dot ? `<span class="ed-ava__dot${dot[0]}" title="${dot[1]}"></span>` : "";
}

/** Как на сервере (presence._rank): смотрят, на AsoPlay, в сети в соцсети, остальные — кто был позже */
function _friendOrder(a, b) {
  const rank = f => (f.watching ? 0 : f.on_asoplay ? 1 : f.social ? 2 : 3);
  return rank(a) - rank(b)
    || (rank(a) === 3 ? (b.last_seen || 0) - (a.last_seen || 0) : 0)
    || a.name.localeCompare(b.name, "ru");
}

/** Друг зашёл в соцсеть или вышел оттуда (событие соцсети через соединение сервер–сервер) */
export function _applySocialPresence(items, ev) {
  const f = items.find(x => x.id === ev?.user_id);
  if (!f || f.deleted) return false;
  f.social = ev.online_where === "site" || ev.online_where === "mobile" ? ev.online_where : null;
  if (Number.isInteger(ev.last_seen)) f.last_seen = ev.last_seen;
  items.sort(_friendOrder);
  return true;
}

/** Событие о друге → его строка. Ушёл с AsoPlay — «был в сети только что» */
export function _applyFriendPresence(items, ev) {
  const f = items.find(x => x.id === ev?.user?.id);
  if (!f || f.deleted) return false;
  const was = f.on_asoplay;
  f.on_asoplay = !!ev.on_asoplay;
  f.watching = f.on_asoplay ? (ev.watching || null) : null;
  if (was && !f.on_asoplay) f.last_seen = Math.floor(Date.now() / 1000);
  items.sort(_friendOrder);
  return true;
}

/** Буква лежит под фото: фото не загрузилось — видна буква */
export function _avaInner(f) {
  const letter = Array.from((f.name || "А").trim())[0]?.toUpperCase() || "А";
  const img = f.avatar ? `<img src="${esc(f.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.remove()" />` : "";
  return `<span class="ed-ava__initials">${esc(letter)}</span>${img}`;
}

/** Аватар друга в блоке «Друзья» тайтла: буква под фото (_avaInner) и точка присутствия (_presenceDot) */
export function _friendAva(f) {
  return `<span class="ed-ava friend-ava">${_avaInner(f)}${_presenceDot(f)}</span>`;
}

/** Подпись под именем — словами Anime Social (user_presence_html): «в сети», «онлайн на AsoPlay», «смотрит «…» на
 *  AsoPlay», «в сети и на AsoPlay», «в сети, смотрит «…» на AsoPlay». Строка только про AsoPlay — фиолетовая
 *  (is-client), у «и там и там» фиолетовая лишь часть про AsoPlay (.presence-also). У тех, кто не в сети, соцсеть
 *  пишет город, а его в кратких данных пользователя нет — пишем, когда человек был в сети */
function _friendMeta(f) {
  const watch = f.watching
    ? `смотрит <a class="presence-client" href="${esc(f.watching.path)}">«${esc(f.watching.title)}»</a> на AsoPlay` : "";
  const kind = _presenceKind(f);
  if (kind === "both") return `в сети<span class="presence-also">${watch ? `, ${watch}` : " и на AsoPlay"}</span>`;
  if (kind === "client") return watch || "онлайн на AsoPlay";
  if (kind === "on") return f.social === "mobile" ? "в сети с телефона" : "в сети";
  if (f.last_seen) return esc(`${f.sex === 1 ? "был" : "была"} в сети ${_ago(f.last_seen)}`);
  return "не в сети";
}

// Сам удалил аккаунт — как у соцсети (friends/item.tpl): пометка вместо «в сети», без точки и «Написать»
export const DELETED_MARK = `<span class="deleted-mark"><i class="fas fa-user-slash" aria-hidden="true"></i>Профиль удалён</span>`;

/** Строка друга: аватар с точкой, имя со значками, подпись _friendMeta, «Написать» и меню «⋯» (профиль
 *  на AsoPlay, страница в соцсети, «Удалить из друзей»). Удалившему аккаунт — пометка «Профиль удалён»,
 *  без точки и «Написать» */
export function _friendItem(f) {
  const site = socialSiteName();
  const verify = f.verified ? `<i class="fas fa-circle-check ed-user__verify" title="Подтверждённая страница" aria-label="Подтверждённая страница"></i>` : "";
  const elite = f.elite ? `<i class="fas fa-gem ed-user__elite" title="Элита" aria-label="Элита"></i>` : "";
  return `
    <div class="ed-user friends__item" data-user-id="${f.id}">
      <a class="ed-ava ed-ava--lg friends__ava" href="${esc(f.profile_path)}" tabindex="-1" aria-hidden="true">${_avaInner(f)}${f.deleted ? "" : _presenceDot(f)}</a>
      <div class="ed-user__info">
        <a class="ed-user__name" href="${esc(f.profile_path)}"><span class="ed-user__text">${esc(f.name)}</span>${verify}${elite}</a>
        <div class="ed-user__meta${!f.deleted && _presenceKind(f) === "client" ? " is-client" : ""}">${f.deleted ? DELETED_MARK : _friendMeta(f)}</div>
      </div>
      <div class="friends__actions">
        ${f.deleted ? "" : `<button type="button" class="ed-btn ed-btn--secondary ed-btn--sm" data-friend-write="${f.id}" aria-label="Написать ${esc(f.name)}"><i class="fas fa-comment" aria-hidden="true"></i><span class="friends__label">Написать</span></button>`}
        <div class="friends__menu-wrap">
          <button type="button" class="ed-iconbtn" data-friend-menu aria-label="Действия" aria-haspopup="menu" aria-expanded="false"><i class="fas fa-ellipsis-h" aria-hidden="true"></i></button>
          <div class="ed-menu friends__menu" role="menu" hidden>
            <a class="ed-menu__item" role="menuitem" href="${esc(f.profile_path)}"><i class="fas fa-user" aria-hidden="true"></i>Профиль на AsoPlay</a>
            <a class="ed-menu__item" role="menuitem" href="${esc(f.social_url)}" target="_blank" rel="noopener"><i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>Страница в ${esc(site)}</a>
            <div class="ed-menu__divider" role="separator"></div>
            <button type="button" class="ed-menu__item is-danger" role="menuitem" data-friend-remove="${f.id}"><i class="fas fa-user-minus" aria-hidden="true"></i>Удалить из друзей</button>
          </div>
        </div>
      </div>
    </div>`;
}
