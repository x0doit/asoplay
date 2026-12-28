/*
 * «Продолжить как …» из Anime Social: кто вошёл в соцсеть (ответ один на вкладку), отказ от подсказки на
 * несколько дней и сама подсказка. Ответ соцсети забывается только здесь — resetAsHint.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { ctx, authConfig, _socialLogin, socialSiteName, esc } from "./context.js";
import { _avatarHtml, _upgradeAvatars } from "./ui.js";

/** Вход через Anime Social — полный переход на сервер (/auth/as/start), а не SPA-маршрут:
 *  абсолютный адрес перехватчик ссылок пропускает */
export function _asLoginUrl(next) {
  const target = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
  return new URL(`${ctx.backendUrl || ""}/auth/as/start?next=${encodeURIComponent(target)}`, location.href).href;
}

// Кто вошёл в Anime Social в этом браузере: соцсеть отвечает по своей cookie входа, а читать ответ
// (CORS) можно только сайтам-клиентам. Пользователь соцсети, false — не вошёл, null — неизвестно.
let _asHintPromise = null;

/** Забыть ответ соцсети о входе — «Продолжить как» спросит её заново (выход, конец сессии) */
export function resetAsHint() {
  _asHintPromise = null;
}
/** Кто вошёл в соцсеть в этом браузере: GET {as_api_url}/auth/web/session с её cookie, ждём до 3 с.
 *  Пользователь соцсети; false — не вошёл или удалил аккаунт; null — нет as_login/as_api_url
 *  или ответа. Промис один на вкладку, его сбрасывают выход и закрытый вход (_sessionEnded). */
export function _asHint() {
  if (!authConfig.as_login || !authConfig.as_api_url) return Promise.resolve(null);
  if (!_asHintPromise) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    _asHintPromise = fetch(`${authConfig.as_api_url}/auth/web/session`, { credentials: "include", signal: ctrl.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        if (!j?.ok || !j.data) return null;
        // Сам удалил аккаунт — подсказки нет: она привела бы на экран соцсети «Аккаунт удалён»
        return j.data.logged_in && j.data.user?.id && !j.data.user.deleted ? j.data.user : false;
      })
      .catch(() => null)
      .finally(() => clearTimeout(timer));
  }
  return _asHintPromise;
}

/** Имя пользователя соцсети для подсказки и входа: «Имя Фамилия», иначе alias, иначе «Пользователь». */
export function _asUserName(user) {
  return `${user.first_name || ""} ${user.last_name || ""}`.trim() || user.alias || "Пользователь";
}

/** Адрес аватара пользователя соцсети: medium, иначе small, иначе original; нет — пустая строка. */
export function _asUserAvatar(user) {
  return user.avatar?.medium || user.avatar?.small || user.avatar?.original || "";
}

// «Имя Фамилия, это вы?» — гостю, который вошёл в Anime Social. «Нет» не спрашивает этот аккаунт 30 дней
const AS_HINT_DISMISS_KEY = "av_as_hint_dismissed";
const AS_HINT_DISMISS_DAYS = 30;

/** Аккаунту uid на подсказке «это вы?» ответили «Нет» и срок не вышел (av_as_hint_dismissed
 *  { uid, until } в localStorage); другой uid, нет записи или сбой чтения — false. */
function _asHintDismissed(uid) {
  try {
    const saved = JSON.parse(localStorage.getItem(AS_HINT_DISMISS_KEY) || "null");
    return !!saved && saved.uid === uid && saved.until > Date.now();
  } catch (_) { return false; }
}

/** Запомнить «Нет» на подсказке для аккаунта uid на 30 дней: av_as_hint_dismissed { uid, until }
 *  в localStorage; запись одна — прежний аккаунт затирается, сбой записи молча. */
function _dismissAsHint(uid) {
  try { localStorage.setItem(AS_HINT_DISMISS_KEY, JSON.stringify({ uid, until: Date.now() + AS_HINT_DISMISS_DAYS * 864e5 })); } catch (_) {}
}

/** Гостю, вошедшему в соцсеть (_asHint), — карточка .as-hint «Имя, это вы?» в body: «Продолжить»
 *  ведёт на /auth/as/start с возвратом на страницу, открытую при нажатии, «Нет» прячет её на 30 дней.
 *  Не показывается на /login, при выключенном входе через соцсеть, после «Нет» и второй раз. */
export async function maybeOfferAsAccount() {
  if (ctx.state.user || !_socialLogin() || location.pathname.startsWith("/login")) return;
  const user = await _asHint();
  if (!user || ctx.state.user || _asHintDismissed(user.id) || location.pathname.startsWith("/login")) return;
  if (document.querySelector(".as-hint")) return;
  const name = _asUserName(user);
  const site = socialSiteName();
  const card = document.createElement("section");
  card.className = "as-hint";
  card.setAttribute("aria-label", `Вход через ${site}`);
  card.innerHTML = `
    ${_avatarHtml({ name })}
    <div class="as-hint__body">
      <p class="as-hint__title">${esc(name)}, это вы?</p>
      <p class="as-hint__text">Продолжить под этим аккаунтом ${esc(site)}?</p>
      <div class="as-hint__actions">
        <a class="ed-btn ed-btn--primary ed-btn--sm" href="${esc(_asLoginUrl(location.pathname + location.search))}" data-hint-yes>Продолжить</a>
        <button type="button" class="ed-btn ed-btn--ghost ed-btn--sm" data-hint-no>Нет</button>
      </div>
    </div>`;
  document.body.appendChild(card);
  _upgradeAvatars(card, _asUserAvatar(user));
  // Возврат — на страницу, открытую в момент нажатия: по сайту могли перейти после показа
  card.querySelector("[data-hint-yes]").addEventListener("click", e => {
    e.currentTarget.href = _asLoginUrl(location.pathname + location.search);
  });
  card.querySelector("[data-hint-no]").addEventListener("click", () => {
    _dismissAsHint(user.id);
    card.remove();
  });
}
