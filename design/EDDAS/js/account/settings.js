/*
 * Страница «Настройки»: общие (аккаунт, автосписки, любимая озвучка, тема) и конфиденциальность.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { applyTheme, getTheme, themeLabel } from "../shared/color-theme.js";
import * as siteState from "../shared/site.js";
import { ctx, authConfig, PRIVACY_DEFAULTS, _fetchJson, socialSiteUrl, socialSiteName, esc } from "./context.js";
import { _openDialog, _pageHead } from "./ui.js";
import { openGate } from "./gate.js";
import { store } from "./store.js";

/** «Настройки → Аккаунт»: имя, профиль и почта */
export function _accountKv(s) {
  return `<dt>Имя</dt><dd>${esc(s.name || s.email || "")}</dd>
              ${s.handle ? `<dt>Профиль</dt><dd><a href="${esc(s.profile_path || "/@" + s.handle)}">@${esc(s.handle)}</a></dd>` : ""}
              ${s.email ? `<dt>Электронная почта</dt><dd>${esc(s.email)}</dd>` : ""}`;
}

/** Страница «Настройки»: «Общие» (аккаунт, автосписки, любимая озвучка, тема) или при tab «privacy»
 *  «Конфиденциальность»; гость — окно входа и /login?next= с этой же вкладкой. Переключатели сохраняют
 *  store.setAutoAddLists и store.setPrivacy, тема — applyTheme; вкладки темы следят за av:theme */
export async function viewMySettings(tab) {
  ctx.setActive("my-settings");
  if (!ctx.state.user) {
    openGate("settings");
    ctx.nav(`/login?next=/my/settings${tab === "privacy" ? "/privacy" : ""}`, { replace: true });
    return;
  }
  const s = ctx.state.user;
  const privacy = { ...PRIVACY_DEFAULTS, ...(ctx.state.privacy || {}) };
  const autoLists = ctx.state.autoAddLists !== false;
  const activeTab = tab === "privacy" ? "privacy" : "general";
  // «Любимая озвучка» — свой модуль, его грузит только эта вкладка. Не загрузился (сайт обновился, а вкладка открыта
  // до выпуска) — страница без этой строки и просьба перезагрузить; сами не перезагружаем: человек может смотреть серию
  const favDub = activeTab === "general"
    ? await import("./fav-dub-settings.js").catch(() => { siteState.askReload(); return null; }) : null;
  if (!location.pathname.startsWith("/my/settings")) return;  // пока грузился модуль, ушли на другую страницу
  const tabLink = (key, href, label) => `<a class="ed-tabs__item${activeTab === key ? " is-active" : ""}" href="${href}"${activeTab === key ? ' aria-current="page"' : ""}>${label}</a>`;
  const theme = getTheme();
  const themeOption = (value) => `<button type="button" class="ed-tabs__item${theme === value ? " is-active" : ""}" role="radio" aria-checked="${theme === value}" data-theme-value="${value}">${esc(themeLabel(value))}</button>`;

  ctx.outlet.innerHTML = `
    <div class="page-stack settings-page">
      ${_pageHead("Настройки")}
      <nav class="ed-tabs ed-tabs--line" aria-label="Разделы настроек">
        ${tabLink("general", "/my/settings", "Общие")}${tabLink("privacy", "/my/settings/privacy", "Конфиденциальность")}
      </nav>
      ${activeTab === "general" ? `
        <section class="ed-panel" aria-labelledby="avSetAccount">
          <div class="ed-panel__head"><span id="avSetAccount">Аккаунт</span></div>
          <div class="ed-panel__body settings-body">
            <dl class="ed-kv" id="avSetAccountKv">
              ${_accountKv(s)}
            </dl>
            <div class="ed-note"><i class="fas fa-circle-info" aria-hidden="true"></i><div>Имя и пароль меняются в <a href="${esc(socialSiteUrl())}" target="_blank" rel="noopener">кабинете ${esc(socialSiteName())}</a>.</div></div>
          </div>
        </section>
        <section class="ed-panel" aria-labelledby="avSetWatch">
          <div class="ed-panel__head"><span id="avSetWatch">Просмотр</span></div>
          <div class="ed-panel__body settings-body">
            <div class="settings-option">
              <label class="ed-switch"><span>Добавлять в «Смотрю» и «Просмотрено» автоматически</span><input type="checkbox" role="switch" id="avAutoAddToggle" ${autoLists ? "checked" : ""} /></label>
              <p class="settings-help">Вместе с этим отключается правило «30 дней без просмотра, тайтл переходит в „Брошено“». Автопереключение серий включается под плеером.</p>
            </div>
            ${favDub ? favDub.favDubRow() : ""}
          </div>
        </section>
        <section class="ed-panel" aria-labelledby="avSetLook">
          <div class="ed-panel__head"><span id="avSetLook">Оформление</span></div>
          <div class="ed-panel__body settings-body">
            <div class="ed-field">
              <span class="ed-field__label" id="avThemeLabel">Тема</span>
              <div class="tabs-scroll"><div class="ed-tabs theme-tabs" role="radiogroup" aria-labelledby="avThemeLabel">
                ${themeOption("system")}${themeOption("light")}${themeOption("dark")}
              </div></div>
              <div class="ed-field__note">Выбор хранится в этом браузере.</div>
            </div>
          </div>
        </section>
      ` : `
        <section class="ed-panel" aria-labelledby="avSetPrivacy">
          <div class="ed-panel__head"><span id="avSetPrivacy">Публичный профиль</span></div>
          <div class="ed-panel__body settings-body">
            <div class="settings-option">
              <label class="ed-switch"><span>Скрыть мои списки</span><input type="checkbox" role="switch" id="avHideListsToggle" ${privacy.hide_lists ? "checked" : ""} /></label>
              <p class="settings-help">Другие пользователи увидят надпись «Списки скрыты настройками приватности». Вы сами видите списки как обычно.</p>
            </div>
            <div class="settings-option">
              <label class="ed-switch"><span>Скрыть активность</span><input type="checkbox" role="switch" id="avHideActivityToggle" ${privacy.hide_activity ? "checked" : ""} /></label>
              <p class="settings-help">Скрытая активность не передаётся посторонним ни на странице, ни через API.</p>
            </div>
          </div>
        </section>
        ${authConfig.as_login ? `
        <section class="ed-panel" aria-labelledby="avSetPresence">
          <div class="ed-panel__head"><span id="avSetPresence">Присутствие</span></div>
          <div class="ed-panel__body settings-body">
            <div class="settings-option">
              <label class="ed-switch"><span>Показывать, что я на AsoPlay</span><input type="checkbox" role="switch" id="avShowPresenceToggle" ${privacy.hide_presence ? "" : "checked"} /></label>
              <p class="settings-help">Друзья увидят «онлайн на AsoPlay» здесь и в ${esc(socialSiteName())}. В ${esc(socialSiteName())} отметка видна, если вы вошли в AsoPlay через ${esc(socialSiteName())}.</p>
            </div>
            <div class="settings-option">
              <label class="ed-switch"><span>Показывать, что я смотрю</span><input type="checkbox" role="switch" id="avShowWatchingToggle" ${privacy.show_watching && !privacy.hide_presence ? "checked" : ""}${privacy.hide_presence ? " disabled" : ""} /></label>
              <p class="settings-help">Рядом с отметкой появится тайтл, который сейчас играет у вас в плеере, со ссылкой на него.</p>
            </div>
          </div>
        </section>` : ""}
      `}
    </div>`;

  if (activeTab === "general") {
    const autoAdd = document.querySelector("#avAutoAddToggle");
    autoAdd?.addEventListener("change", e => store.setAutoAddLists(e.target.checked));
    onPrefs(autoAdd, () => { autoAdd.checked = !!ctx.state.autoAddLists; });
    favDub?.bindFavDub(ctx.outlet.querySelector(".fav-dub"), {
      get: () => store.getFavoriteDub(),
      set: name => store.setFavoriteDub(name),
      chosen: () => Object.values(ctx.state.dubPrefs || {}).filter(key => key && !String(key).startsWith("sub:")),
      fetchJson: _fetchJson,
      openDialog: _openDialog,
    });
    const themeTabs = document.querySelector(".theme-tabs");
    // The header and the sheet can change the theme while this page is open.
    const paintTheme = () => {
      if (!themeTabs?.isConnected) { document.removeEventListener("av:theme", paintTheme); return; }
      themeTabs.querySelectorAll("[data-theme-value]").forEach(b => {
        const on = b.dataset.themeValue === getTheme();
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-checked", String(on));
      });
    };
    themeTabs?.addEventListener("click", (e) => {
      const b = e.target.closest("[data-theme-value]");
      if (b) applyTheme(b.dataset.themeValue);
    });
    document.addEventListener("av:theme", paintTheme);
  } else {
    const hideLists = document.querySelector("#avHideListsToggle");
    const hideActivity = document.querySelector("#avHideActivityToggle");
    hideLists?.addEventListener("change", e => store.setPrivacy({ hide_lists: e.target.checked }));
    hideActivity?.addEventListener("change", e => store.setPrivacy({ hide_activity: e.target.checked }));
    // Без отметки «на AsoPlay» показывать, что смотрю, не к чему: переключатель выключен и недоступен,
    // а сохранённый выбор вернётся вместе с отметкой
    const presence = document.querySelector("#avShowPresenceToggle");
    const watching = document.querySelector("#avShowWatchingToggle");
    presence?.addEventListener("change", e => {
      store.setPrivacy({ hide_presence: !e.target.checked });
      if (!watching) return;
      watching.disabled = !e.target.checked;
      watching.checked = e.target.checked && !!ctx.state.privacy?.show_watching;
    });
    watching?.addEventListener("change", e => store.setPrivacy({ show_watching: e.target.checked }));
    onPrefs(hideLists, () => {
      const p = ctx.state.privacy || {};
      hideLists.checked = !!p.hide_lists;
      if (hideActivity) hideActivity.checked = !!p.hide_activity;
      if (presence) presence.checked = !p.hide_presence;
      if (!watching) return;
      watching.disabled = !!p.hide_presence;
      watching.checked = !p.hide_presence && !!p.show_watching;
    });
  }
}

/** Настройку сменили в другой вкладке (кадр «settings», account/live-prefs.js): paint перекрашивает переключатели
 *  на месте, без перерисовки страницы — по av:prefs-updated, пока node на странице; ушёл — подписка снимается сама. */
function onPrefs(node, paint) {
  if (!node) return;
  const run = () => (node.isConnected ? paint() : document.removeEventListener("av:prefs-updated", run));
  document.addEventListener("av:prefs-updated", run);
}
