/*
 * Публичный профиль: удалённый профиль и сама страница — шапка, режимы «Обзор» и «Дневник
 * активности», активность и прокрутка к спискам. Вкладки списков — в profile-lists.js.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, _fetchJson, esc } from "./context.js";
import { _avatarHtml, _upgradeAvatars, _privacyGate } from "./ui.js";
import { LIST_LABELS, LIST_ORDER } from "./lists-common.js";
import { _switchActivityMode, renderActivityGraph } from "./activity.js";
import { _profileStats, _profileLists } from "./profile-lists.js";
import { setLiveActivity } from "./live-activity.js";

/** Человек сам удалил аккаунт — как profile/deleted.tpl соцсети: имя, аватар (фото сервер отдаёт только вошедшим, гостю
 *  — буква) и «Профиль удалён пользователем»; списков и активности нет */
function _profileDeleted(user) {
  _profileShown = null;
  ctx.outlet.innerHTML = `
    <div class="page-stack profile-page">
      <section class="ed-panel deleted-profile" aria-labelledby="avProfileName">
        <div class="ed-empty">
          ${_avatarHtml(user, "deleted-profile__ava")}
          <h1 class="ed-empty__title deleted-profile__name" id="avProfileName">${esc(user.name || user.handle)}</h1>
          <div class="ed-empty__text deleted-profile__note"><i class="fas fa-user-slash" aria-hidden="true"></i>Профиль удалён пользователем</div>
          <div class="ed-empty__action"><a href="/" class="ed-btn ed-btn--secondary">На главную</a></div>
        </div>
      </section>
    </div>`;
  _upgradeAvatars(ctx.outlet, user.avatar || "");
}

// Открытый сейчас профиль ({id, handle, lists}): его хозяин сам удалил аккаунт (кадр friend_deleted друзьям) — профиль
// перерисовывается заглушкой, списки и активность уходят сразу, а не при следующем переходе
export let _profileShown = null;

/** Профиль @handle: GET /profile/{handle}/summary (days=30 на экране до 720px, иначе 365), списки по
 *  вкладкам из /profile/{handle}/lists и активность; скрытое приватностью видит только хозяин.
 *  Ошибка 5xx — «временно недоступен», другая — 404; удалённый — заглушка; lists — прокрутка к спискам */
export async function viewProfile(handle, { lists = false } = {}) {
  _profileShown = null;
  ctx.setActive(null);
  let data;
  try {
    const period = window.matchMedia("(max-width: 720px)").matches ? 30 : 365;
    data = await _fetchJson(`/profile/${encodeURIComponent(handle)}/summary?days=${period}`);
  } catch (exc) {
    // 5xx — соцсеть или сервер сейчас не ответили: это не «профиля нет», страница повторит запрос
    ctx.outlet.innerHTML = ctx.errorPage((exc?.status || 0) >= 500 ? {
      code: String(exc.status),
      title: "Профиль временно недоступен",
      message: "Не удалось получить данные профиля. Попробуйте повторить чуть позже.",
      action: { href: location.pathname, label: "Повторить" },
      secondary: { href: "/", label: "На главную" },
    } : {
      code: "404",
      title: "Профиль не найден",
      message: `Пользователь @${handle} не существует или был удалён.`,
      action: { href: "/", label: "На главную" },
      variant: "confused",
    });
    return;
  }
  if (data.deleted) {
    _profileDeleted(data.user);
    return;
  }
  const { user, is_owner, privacy, counts, activity } = data;
  _profileShown = { id: user.id, handle, lists };
  const listsHidden = privacy.hide_lists && !is_owner;
  const activityHidden = privacy.hide_activity && !is_owner;
  ctx.setActive(is_owner ? "profile" : null);

  const tabs = counts ? LIST_ORDER.map(s => {
    const label = LIST_LABELS[s].one;
    const c = counts[s] || 0;
    return `<button type="button" class="ed-tabs__item seg-item" data-status="${s}" aria-pressed="false">
      ${esc(label)}${c ? `<span class="ed-tabs__count">${c}</span>` : ""}
    </button>`;
  }).join("") : "";
  const stats = !listsHidden && counts ? _profileStats(counts) : "";

  ctx.outlet.innerHTML = `
    <div class="page-stack profile-page">
      <section class="ed-panel profile-hero" aria-labelledby="avProfileName">
        ${_avatarHtml(user, "ed-ava--lg profile-ava")}
        <div class="profile-info">
          <h1 class="profile-name" id="avProfileName">${esc(user.name || ("@" + user.handle))}</h1>
          <div class="profile-handle">@${esc(user.handle)}</div>
          ${stats ? `<p class="profile-stats">${esc(stats)}</p>` : ""}
        </div>
        ${is_owner ? `<a class="ed-btn ed-btn--secondary profile-privacy" href="/my/settings/privacy"><i class="fas fa-lock" aria-hidden="true"></i>Приватность</a>` : ""}
      </section>

      <div class="ed-tabs ed-tabs--line profile-nav" role="group" aria-label="Раздел профиля">
        <button type="button" class="ed-tabs__item is-active" data-profile-mode="overview" aria-pressed="true">Обзор</button>
        <button type="button" class="ed-tabs__item" data-profile-mode="diary" aria-pressed="false">Дневник активности</button>
      </div>
      <div class="profile-content" data-mode="overview">
        <section class="ed-panel profile-library" aria-labelledby="avLibraryTitle">
          <div class="ed-panel__head"><h2 id="avLibraryTitle">Списки</h2></div>
          <div class="ed-panel__body">
            ${listsHidden
              ? _privacyGate("Списки скрыты настройками приватности.")
              : `<div class="ed-tabs tabs-wrap profile-seg" id="avProfileTabs">${tabs}</div>
                 <div id="avProfileList" class="profile-list-stage" aria-live="polite"></div>`}
          </div>
        </section>

        ${activityHidden
          ? _privacyGate("Активность скрыта настройками приватности.", "profile-activity-gate")
          : `<section id="avProfileActivity" class="ed-panel activity-box" aria-label="Активность"></section>`}
      </div>
    </div>`;
  _upgradeAvatars(ctx.outlet, user.avatar || "");

  const profile = ctx.outlet.querySelector(".profile-page");
  const content = profile.querySelector(".profile-content");
  const setMode = (mode) => {
    content.dataset.mode = mode;
    profile.querySelectorAll("[data-profile-mode]").forEach(button => {
      const selected = button.dataset.profileMode === mode;
      button.classList.toggle("is-active", selected);
      button.setAttribute("aria-pressed", String(selected));
    });
  };
  profile.querySelectorAll("[data-profile-mode]").forEach(button => {
    button.addEventListener("click", () => {
      const box = profile.querySelector("#avProfileActivity");
      if (box?.querySelector(".gh-view-btn")) _switchActivityMode(box, button.dataset.profileMode);
      else setMode(button.dataset.profileMode);
    });
  });

  if (!listsHidden && counts) _profileLists(profile, handle, is_owner, counts);

  if (!activityHidden) {
    const box = profile.querySelector("#avProfileActivity");
    if (box) {
      box._paintProfileMode = setMode;
      box._openDiary = (chooseMonth = false) => {
        _switchActivityMode(box, "diary", { preservePeriod: !chooseMonth });
      };
      const fetchFn = async (days) => {
        try {
          return await _fetchJson(`/profile/${encodeURIComponent(handle)}/activity?days=${days}`);
        } catch (_) { return null; }
      };
      // Пагинированный recent для «Показать ещё» и фильтра — отдельный
      // эндпоинт, респектит приватность через is_owner check на сервере.
      box._fetchRecent = async ({ group, offset, limit, date }) => {
        try {
          let u = `/profile/${encodeURIComponent(handle)}/activity/recent`
                + `?offset=${offset}&limit=${limit}&group=${encodeURIComponent(group)}`;
          if (date) u += `&date=${encodeURIComponent(date)}`;
          return await _fetchJson(u);
        } catch (_) { return null; }
      };
      renderActivityGraph(box, activity, fetchFn);
      setLiveActivity(is_owner ? box : null);  // свой дневник сменился в любой вкладке — блок перечитывается
    }
  }

  // /@handle/lists — сразу к спискам: «Аниме» в профиле соцсети ведёт сюда «во все списки»
  const library = lists && profile.querySelector(".profile-library");
  if (library) {
    const header = document.querySelector(".app-header");
    requestAnimationFrame(() => window.scrollTo({
      top: library.getBoundingClientRect().top + window.scrollY - (header?.offsetHeight || 0) - 12,
    }));
  }
}
