/*
 * Шапка сайта для вошедшего и гостя (меню профиля, пункты разделов, вкладка аккаунта) и выход из
 * аккаунта.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { activeSection } from "../shared/navigation.js";
import { syncThemeLabels } from "../shared/color-theme.js";
import * as realtime from "../shared/realtime.js";
import * as socialBell from "./social-bell.js";
import { ctx, authConfig, _fetchJson, registerUrl, socialSiteUrl, socialSiteName, esc } from "./context.js";
import { _avatarHtml, _upgradeAvatars, _profilePath } from "./ui.js";
import { _resetPersonal } from "./personal.js";
import { _clearProgressQueues } from "./progress.js";
import { resetAsHint } from "./as-hint.js";
import { _dropTitleFriends } from "./title-friends.js";

// Вход закрыли: выход в другой вкладке, блокировка или человек сам удалил аккаунт (4001), а вкладка, пропустившая 4001
// (телефон в фоне, связь рвалась), узнаёт это по гостевому hello. Шапка и текущая страница — как у гостя: своё прежнего
// входа убрано сразу, страница перестроена (app.js rerender: играющее видео — после его остановки); удалил аккаунт —
// ещё и окно «Аккаунт удалён». Свой выход (logout) сюда не идёт: его 4001 приходит, пока ждём ответ /auth/logout
export let _signingOut = false;

/** Выход: POST /auth/logout (сбой не мешает), realtime — заново гостем; сброс очередей прогресса,
 *  личного, «Продолжить как» и друзей тайтла, шапка гостя. Пока идёт — _signingOut, чтобы свой 4001
 *  не попал в _sessionEnded. */
export async function logout() {
  // Сервер закрывает сокет этой вкладки (4001) ещё до ответа: это свой выход, не «вход закрыли» (_sessionEnded)
  _signingOut = true;
  try {
    try { await _fetchJson("/auth/logout", { method: "POST" }); } catch (_) {}
    // Живое соединение было от имени человека — переподключаемся гостем
    realtime.restart();
    _clearProgressQueues();
    ctx.state.user = null;
    _resetPersonal();
    resetAsHint();
    _dropTitleFriends();
    renderHeader();
  } finally {
    _signingOut = false;
  }
}

let cleanupHeader = () => {};

/** Шапка #avAccountSlot, пункты #avNavPersonal и #avSheetPersonal, вкладка #avTabAccount по входу:
 *  гость — «Войти» и «Создать аккаунт»; вошедший — меню профиля с выходом, колокольчик при as_login.
 *  Слушатели document снимаются cleanupHeader при перерисовке; [data-social-link] ведут на соцсеть. */
export function renderHeader() {
  const slot = document.querySelector("#avAccountSlot");
  if (!slot) return;
  cleanupHeader();
  const user = ctx.state.user;
  const navPersonal = document.querySelector("#avNavPersonal");
  const sheetPersonal = document.querySelector("#avSheetPersonal");
  const tab = document.querySelector("#avTabAccount");
  document.querySelectorAll("[data-social-link]").forEach(a => { a.href = socialSiteUrl(); });

  if (!user) {
    slot.innerHTML = `
      <div class="app-header__actions app-header__actions--guest">
        <a class="ed-btn ed-btn--ghost" href="/login" data-nav="login">Войти</a>
        <a class="ed-btn ed-btn--primary app-guest-register" href="${esc(registerUrl())}" target="_blank" rel="noopener">
          <span class="app-guest-register__full">Создать аккаунт</span><span class="app-guest-register__short">Регистрация</span>
        </a>
      </div>`;
    if (navPersonal) { navPersonal.hidden = true; navPersonal.innerHTML = ""; }
    if (sheetPersonal) sheetPersonal.innerHTML = `
      <div class="ed-menu__divider" role="separator"></div>
      <a class="ed-menu__item" href="/login" data-nav="login"><i class="fas fa-right-to-bracket" aria-hidden="true"></i>Войти</a>
      <a class="ed-menu__item" href="${esc(registerUrl())}" target="_blank" rel="noopener"><i class="fas fa-user-plus" aria-hidden="true"></i>Создать аккаунт в ${esc(socialSiteName())}</a>`;
    if (tab) {
      tab.href = "/login";
      tab.dataset.nav = "login";
      tab.setAttribute("aria-label", "Войти");
      tab.innerHTML = `<i class="fas fa-right-to-bracket" aria-hidden="true"></i>`;
    }
    socialBell.unmount(true);
    ctx.setActive(activeSection() || null);
    return;
  }

  const name = user.name || user.email || "Аккаунт";
  const profile = _profilePath(user);
  // Друзья приходят из Anime Social — без входа через соцсеть разделу неоткуда их взять
  const friends = !!authConfig.as_login;
  slot.innerHTML = `
    ${friends ? `<div class="app-header__action app-bell" id="avSocialBell"></div>` : ""}
    <div class="app-header__action">
      <button type="button" class="app-user" id="avAccountBtn" aria-haspopup="menu" aria-expanded="false" aria-controls="avAccountDrop" aria-label="Меню профиля">
        ${_avatarHtml(user)}
        <span class="app-user__name">${esc(name)}</span>
        <i class="fas fa-chevron-down" aria-hidden="true"></i>
      </button>
      <div class="app-popover app-popover--menu" id="avAccountDrop" role="menu" aria-label="Меню профиля">
        <a class="app-menu__head" href="${esc(profile)}" data-nav="profile">${_avatarHtml(user)}<span><b>${esc(name)}</b><span>Мой профиль</span></span></a>
        <div class="ed-menu__divider" role="separator"></div>
        <a class="ed-menu__item" role="menuitem" href="/my/continue"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i>Продолжить просмотр</a>
        <a class="ed-menu__item" role="menuitem" href="/my/lists"><i class="fas fa-list" aria-hidden="true"></i>Списки</a>
        <a class="ed-menu__item" role="menuitem" href="/my/favorites"><i class="fas fa-star" aria-hidden="true"></i>Избранное</a>
        ${friends ? `<a class="ed-menu__item" role="menuitem" href="/my/friends"><i class="fas fa-user-group" aria-hidden="true"></i>Друзья</a>` : ""}
        <a class="ed-menu__item" role="menuitem" href="/my/settings"><i class="fas fa-gear" aria-hidden="true"></i>Настройки</a>
        <button type="button" class="ed-menu__item" role="menuitem" data-theme-cycle><i class="fas fa-circle-half-stroke" aria-hidden="true"></i>Тема<span class="app-menu__value" data-theme-label></span></button>
        <div class="ed-menu__divider" role="separator"></div>
        <a class="ed-menu__item" role="menuitem" href="${esc(socialSiteUrl())}" target="_blank" rel="noopener"><i class="fas fa-users" aria-hidden="true"></i>${esc(socialSiteName())}</a>
        <div class="ed-menu__divider" role="separator"></div>
        <button type="button" class="ed-menu__item" role="menuitem" data-logout><i class="fas fa-right-from-bracket" aria-hidden="true"></i>Выйти</button>
      </div>
    </div>`;
  if (navPersonal) {
    navPersonal.hidden = false;
    navPersonal.innerHTML = `
      <div class="app-nav__sep" role="separator"></div>
      <a class="app-nav__item" data-nav="my-continue" href="/my/continue"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i><span>Продолжить</span></a>
      <a class="app-nav__item" data-nav="my-lists" href="/my/lists"><i class="fas fa-list" aria-hidden="true"></i><span>Списки</span></a>
      <a class="app-nav__item" data-nav="my-favorites" href="/my/favorites"><i class="fas fa-star" aria-hidden="true"></i><span>Избранное</span></a>
      ${friends ? `<a class="app-nav__item" data-nav="my-friends" href="/my/friends"><i class="fas fa-user-group" aria-hidden="true"></i><span>Друзья</span></a>` : ""}
      <a class="app-nav__item" data-nav="profile" href="${esc(profile)}"><i class="fas fa-user" aria-hidden="true"></i><span>Мой профиль</span></a>`;
  }
  if (sheetPersonal) sheetPersonal.innerHTML = `
    <div class="ed-menu__divider" role="separator"></div>
    <a class="ed-menu__item" data-nav="my-continue" href="/my/continue"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i>Продолжить просмотр</a>
    <a class="ed-menu__item" data-nav="my-favorites" href="/my/favorites"><i class="fas fa-star" aria-hidden="true"></i>Избранное</a>
    ${friends ? `<a class="ed-menu__item" data-nav="my-friends" href="/my/friends"><i class="fas fa-user-group" aria-hidden="true"></i>Друзья</a>` : ""}
    <a class="ed-menu__item" data-nav="profile" href="${esc(profile)}"><i class="fas fa-user" aria-hidden="true"></i>Мой профиль</a>
    <a class="ed-menu__item" data-nav="my-settings" href="/my/settings"><i class="fas fa-gear" aria-hidden="true"></i>Настройки</a>
    <button type="button" class="ed-menu__item" data-logout><i class="fas fa-right-from-bracket" aria-hidden="true"></i>Выйти</button>`;
  if (tab) {
    tab.href = "/my/lists";
    tab.dataset.nav = "my-lists";
    tab.setAttribute("aria-label", "Списки");
    tab.innerHTML = `<i class="fas fa-list" aria-hidden="true"></i>`;
  }
  _upgradeAvatars(slot, user.avatar || "");
  syncThemeLabels();
  // Колокольчик Anime Social слева от аккаунта (js/account/social-bell.js); без входа через соцсеть чисел взять
  // неоткуда
  if (friends) socialBell.mount(slot.querySelector("#avSocialBell"), socialSiteUrl());
  else socialBell.unmount(true);

  const btn = document.querySelector("#avAccountBtn");
  const drop = document.querySelector("#avAccountDrop");
  const setOpen = (open) => {
    drop.classList.toggle("is-open", open);
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  };
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    setOpen(!drop.classList.contains("is-open"));
  });
  // A link or a menu command closes the menu; the theme item keeps it open to show the new value.
  drop.addEventListener("click", (e) => {
    if (e.target.closest("a[href], [data-logout]")) setOpen(false);
  });
  const closeOutside = (e) => {
    if (!btn.contains(e.target) && !drop.contains(e.target)) setOpen(false);
  };
  const closeEscape = (e) => {
    if (e.key === "Escape" && drop.classList.contains("is-open")) {
      setOpen(false);
      btn.focus();
    }
  };
  const onLogout = async (e) => {
    if (!e.target.closest("[data-logout]")) return;
    await logout();
    ctx.nav("/");
  };
  document.addEventListener("click", closeOutside);
  document.addEventListener("keydown", closeEscape);
  document.addEventListener("click", onLogout);
  cleanupHeader = () => {
    document.removeEventListener("click", closeOutside);
    document.removeEventListener("keydown", closeEscape);
    document.removeEventListener("click", onLogout);
  };
  ctx.setActive(activeSection() || null);
}
