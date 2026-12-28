/*
 * Блоки страницы друзей: «Друзья смотрят», «Написать», заявки и «Возможные друзья», тексты отказов.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, socialSiteName, esc } from "./context.js";
import { _openDialog, _plural } from "./ui.js";
import { _avaInner, DELETED_MARK } from "./friend-items.js";

// Почему соцсеть не пропустила сообщение (server/presence.py, send_message)
const WRITE_REFUSALS = {
  privacy: "Этот человек ограничил, кто может ему писать.",
  friends: "Этот человек принимает сообщения только от друзей.",
  blacklist: "Вы не можете написать этому человеку.",
  blacklisted: "Вы не можете написать этому человеку.",
  blocked: "Страница этого человека заблокирована.",
  banned: "Страница этого человека заблокирована.",
  peer_banned: "Страница этого человека заблокирована.",
  peer_deleted: "Профиль удалён — написать нельзя.",
  not_found: "Такой страницы больше нет.",
};

/** «Смотрят сейчас» сбоку: тайтлы, которые друзья смотрят прямо сейчас, с постером и тем, кто смотрит */
export function _friendsWatchPanel(items) {
  const byTitle = new Map();
  for (const f of items) {
    if (!f.watching) continue;
    if (!byTitle.has(f.watching.mal_id)) byTitle.set(f.watching.mal_id, { ...f.watching, who: [] });
    byTitle.get(f.watching.mal_id).who.push(f.name.split(/\s+/)[0]);
  }
  const titles = [...byTitle.values()].sort((a, b) => b.who.length - a.who.length || a.title.localeCompare(b.title, "ru"));
  const who = (names) => names.length <= 2 ? names.join(" и ") : `${names.slice(0, 2).join(", ")} и ещё ${names.length - 2}`;
  return `
    <section class="ed-panel friends-watch" aria-labelledby="avFriendsWatchHead">
      <div class="ed-panel__head"><span id="avFriendsWatchHead">Смотрят сейчас</span>${titles.length ? `<span class="friends__count">${titles.length}</span>` : ""}</div>
      <div class="ed-panel__body">
        ${titles.length ? `<ul class="friends-watch__list">${titles.map(t => `
          <li><a class="friends-watch__item" href="${esc(t.path)}">
            <span class="friends-watch__poster">${t.poster ? `<img src="${esc(ctx.imgUrl(t.poster))}" alt="" loading="lazy" onerror="this.remove()" />` : ""}<i class="fas fa-film" aria-hidden="true"></i></span>
            <span class="friends-watch__text"><span class="friends-watch__title">${esc(t.title)}</span><span class="friends-watch__who">${esc(who(t.who))}</span></span>
          </a></li>`).join("")}</ul>`
        : `<p class="friends-watch__empty">Сейчас никто из друзей не смотрит. Как только кто-то включит серию, тайтл появится здесь.</p>`}
      </div>
    </section>`;
}

/** «Написать» — окно сообщения, как на сайте соцсети; сообщение уходит в переписку Anime Social */
export function _openWriteDialog(f) {
  const site = socialSiteName();
  const dialog = _openDialog("write-dialog", `
    <button type="button" class="ed-iconbtn av-dialog__close" aria-label="Закрыть" title="Закрыть" data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avWriteTitle">Новое сообщение</h2>
    <div class="ed-user write-dialog__to">
      <span class="ed-ava">${_avaInner(f)}</span>
      <div class="ed-user__info"><div class="ed-user__name"><span class="ed-user__text">${esc(f.name)}</span></div><div class="ed-user__meta">Сообщение придёт в переписку ${esc(site)}</div></div>
    </div>
    <form class="write-dialog__form" novalidate>
      <textarea class="ed-textarea write-dialog__text" maxlength="4000" rows="4" placeholder="Напишите сообщение…" aria-label="Текст сообщения" autofocus></textarea>
      <div class="ed-note ed-note--danger write-dialog__error" role="alert" hidden><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div></div></div>
      <div class="ed-dialog__actions">
        <button type="button" class="ed-btn ed-btn--secondary" data-dialog-close>Отмена</button>
        <button type="submit" class="ed-btn ed-btn--primary" disabled>Отправить</button>
      </div>
    </form>`, { label: "avWriteTitle" });
  const form = dialog.el.querySelector(".write-dialog__form");
  const text = form.querySelector("textarea");
  const send = form.querySelector('[type="submit"]');
  const error = form.querySelector(".write-dialog__error");
  text.addEventListener("input", () => { send.disabled = !text.value.trim(); });
  // Ctrl+Enter — отправить, как в переписке соцсети
  text.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!text.value.trim() || send.disabled) return;
    send.disabled = true;
    error.hidden = true;
    try {
      const r = await _fetchJson(`/account/messages/${f.id}`, { method: "POST", body: { text: text.value } });
      form.outerHTML = `
        <div class="ed-note write-dialog__sent" role="status"><i class="fas fa-circle-check" aria-hidden="true"></i><div>Сообщение отправлено.</div></div>
        <div class="ed-dialog__actions">
          <a class="ed-btn ed-btn--secondary" href="${esc(r.dialog_url)}" target="_blank" rel="noopener">Открыть переписку</a>
          <button type="button" class="ed-btn ed-btn--primary" data-dialog-close autofocus>Готово</button>
        </div>`;
      dialog.el.querySelector("[data-dialog-close][autofocus]")?.focus();
    } catch (exc) {
      let reason = `Не удалось отправить. ${site} не отвечает — попробуйте чуть позже.`;
      if (exc.status === 403) reason = WRITE_REFUSALS[(exc.message.match(/"detail":"([a-z_]+)"/) || [])[1]] || "Этому человеку сейчас нельзя написать.";
      else if (exc.status === 429) reason = "Слишком много сообщений подряд. Подождите немного и отправьте снова.";
      else if (exc.status === 409) reason = `Связь с ${site} потеряна: войдите через ${site} ещё раз.`;
      error.querySelector("div").textContent = reason;
      error.hidden = false;
      send.disabled = false;
    }
  });
}

// Отказы соцсети в действиях с дружбой (server/presence.py, _social_call; detail — код соцсети)
const FRIEND_REFUSALS = {
  blacklisted: "Нельзя: кто-то из вас в чёрном списке у другого.",
  already_friends: "Вы уже друзья.",
  already_sent: "Заявка уже отправлена.",
  incoming_request: "Этот человек уже прислал вам заявку — примите её во вкладке «Заявки».",
  not_found: "Заявка уже неактуальна.",
};
const MUTUAL_FORMS = ["общий друг", "общих друга", "общих друзей"];

/** Текст ошибки действия с дружбой: 429 — не больше 50 заявок в сутки, 409 «not linked» — связь с
 *  соцсетью потеряна, иначе отказ из FRIEND_REFUSALS по коду detail или «… не ответил» */
export function _friendActionError(exc) {
  const site = socialSiteName();
  const code = (String(exc?.message || "").match(/"detail":"([a-z_ ]+)"/) || [])[1] || "";
  if (exc?.status === 429) return "Сегодня больше нельзя отправлять заявки: не больше 50 в сутки, как на сайте.";
  if (exc?.status === 409 && code.startsWith("not linked")) return `Связь с ${site} потеряна: войдите через ${site} ещё раз.`;
  return FRIEND_REFUSALS[code] || `${site} не ответил. Попробуйте ещё раз.`;
}

/** Строка заявки: входящая — «Принять» и «Отклонить», исходящая — «Отменить заявку». Сам удалил аккаунт — пометка
 *  «Профиль удалён», а во входящей только «Отклонить»: в друзья его нельзя */
export function _requestItem(u, kind) {
  const verify = u.verified ? `<i class="fas fa-circle-check ed-user__verify" title="Подтверждённая страница" aria-label="Подтверждённая страница"></i>` : "";
  const meta = u.deleted ? DELETED_MARK : esc(u.location || (kind === "incoming" ? "хочет добавить вас в друзья" : "заявка отправлена"));
  const actions = kind === "incoming"
    ? `${u.deleted ? "" : `<button type="button" class="ed-btn ed-btn--primary ed-btn--sm" data-friend-accept="${u.id}">Принять</button>`}
       <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" data-friend-decline="${u.id}">Отклонить</button>`
    : `<button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" data-friend-cancel="${u.id}">Отменить заявку</button>`;
  return `
    <div class="ed-user friends__item friends__item--wrap" data-user-id="${u.id}">
      <a class="ed-ava ed-ava--lg friends__ava" href="${esc(u.profile_path)}" tabindex="-1" aria-hidden="true">${_avaInner(u)}</a>
      <div class="ed-user__info">
        <a class="ed-user__name" href="${esc(u.profile_path)}"><span class="ed-user__text">${esc(u.name)}</span>${verify}</a>
        <div class="ed-user__meta">${meta}</div>
      </div>
      <div class="friends__actions">${actions}</div>
    </div>`;
}

/** «Возможные друзья» сбоку — как на странице друзей соцсети */
export function _friendsSuggestPanel(items) {
  if (!items?.length) return "";
  return `
    <section class="ed-panel ed-panel--flush" aria-labelledby="avFriendsSuggestHead">
      <div class="ed-panel__head"><span id="avFriendsSuggestHead">Возможные друзья</span></div>
      <div class="ed-panel__body">
        ${items.map(u => {
          const meta = u.mutual ? `${u.mutual} ${_plural(u.mutual, MUTUAL_FORMS)}` : (u.location || "");
          return `
          <div class="ed-user ed-user--compact friends-suggest" data-user-id="${u.id}">
            <a class="ed-ava friends-suggest__ava" href="${esc(u.profile_path)}" tabindex="-1" aria-hidden="true">${_avaInner(u)}</a>
            <div class="ed-user__info">
              <a class="ed-user__name" href="${esc(u.profile_path)}"><span class="ed-user__text">${esc(u.name)}</span></a>
              <div class="friends-suggest__meta">${esc(meta)}</div>
            </div>
            ${u.sent ? `<span class="friends-suggest__sent">Заявка отправлена</span>`
              : `<button type="button" class="ed-iconbtn ed-iconbtn--tonal" data-friend-add="${u.id}" aria-label="Добавить ${esc(u.name)} в друзья" title="Добавить в друзья"><i class="fas fa-user-plus" aria-hidden="true"></i></button>`}
          </div>`;
        }).join("")}
      </div>
    </section>`;
}
