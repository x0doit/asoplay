/*
 * Страница входа (/login) и тексты ошибок входа, в том числе отказов соцсети.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as siteState from "../shared/site.js";
import { ctx, authConfig, _socialLogin, registerUrl, socialSiteUrl, socialSiteName, esc } from "./context.js";
import { _avatarHtml, _upgradeAvatars, _plural } from "./ui.js";
import { _asLoginUrl, _asHint, _asUserName, _asUserAvatar } from "./as-hint.js";
import { login } from "./auth.js";

/** Сам удалил аккаунт (403 account_deleted со сроком restore_until): до какого числа его можно восстановить в
 *  соцсети */
function _deletedLoginMessage(body) {
  const until = Number((String(body).match(/"restore_until":(\d+)/) || [])[1]) || 0;
  const style = { day: "numeric", month: "long", year: "numeric" };
  const date = until ? new Date(until * 1000).toLocaleDateString("ru-RU", style).replace(/\s*г\.$/, "") : "";
  const when = date ? `До ${date} его` : "Его";
  return `Аккаунт удалён. ${when} можно восстановить в ${socialSiteName()} — потом войдите снова.`;
}

/** Текст ошибки входа по exc.status: 401/422 — неверный логин или пароль (при as_login — почта); 403 —
 *  вход по почте выключен, аккаунт удалён (со сроком восстановления) или заблокирован; 503 — вход
 *  недоступен или соцсеть не отвечает; 429 — через N мин (Retry-After, иначе 15); прочее — общий текст. */
function _loginErrorMessage(exc) {
  // С соцсетью вход только по почте — как на её сайте
  if (exc?.status === 401 || exc?.status === 422) return authConfig.as_login ? "Неправильная почта или пароль." : "Неправильный логин или пароль.";
  if (exc?.status === 403 && /password_login_disabled/.test(exc.message)) return "Вход по почте сейчас выключен.";
  if (exc?.status === 403 && /"code":"account_deleted"/.test(exc.message)) return _deletedLoginMessage(exc.message);
  if (exc?.status === 403) return "Аккаунт заблокирован.";
  // Вход через соцсеть выключен на сервере — пароль AsoPlay сам не проверяет
  if (exc?.status === 503 && /login_unavailable/.test(exc.message)) return "Вход временно недоступен.";
  if (exc?.status === 503) return `${socialSiteName()} не отвечает. Попробуйте войти чуть позже.`;
  if (exc?.status === 429) {
    const minutes = Math.max(1, Math.ceil((exc.retryAfter || 900) / 60));
    return `Слишком много попыток входа. Попробуйте снова через ${minutes} ${_plural(minutes, ["минуту", "минуты", "минут"])}.`;
  }
  return "Не удалось войти. Проверьте соединение и попробуйте снова.";
}

const AS_LOGIN_ERRORS = {
  denied: site => `Вход отменён на странице ${site}.`,
  expired: site => `Время на вход истекло. Нажмите «Войти через ${site}» ещё раз.`,
  banned: site => `Аккаунт заблокирован в ${site}.`,
  // Сам удалил аккаунт: восстановить — в соцсети, потом войти снова (срока в адресе нет)
  deleted: site => `Аккаунт удалён в ${site}. Его можно восстановить там — потом войдите снова.`,
  error: site => `Не удалось войти через ${site}. Попробуйте ещё раз или войдите по логину и паролю.`,
  // Вошедший в AsoPlay связывал аккаунт, а в соцсети открыт чужой
  other: site => `В ${site} сейчас открыт другой аккаунт. Войдите там под своим и повторите.`,
  // Вход через соцсеть выключили в её панели, пока человек нажимал кнопку
  disabled: site => `Вход через ${site} сейчас выключен. Войдите по почте и паролю.`,
};

/** Текст ошибки входа через соцсеть по коду из адреса (?as=) для site; чужой код — "". Код берётся только из своих
 *  ключей AS_LOGIN_ERRORS: «toString», «constructor» или «__proto__» в адресе — тоже чужие, а не функции объекта */
export function _asLoginError(code, site) {
  return Object.prototype.hasOwnProperty.call(AS_LOGIN_ERRORS, code) ? AS_LOGIN_ERRORS[code](site) : "";
}

/** Страница входа (/login): кнопка соцсети («Продолжить как …», если человек уже вошёл в неё) и форма почты с
 *  паролем — какие из них, решает панель; после входа — на страницу из next */
export async function viewLogin(params) {
  ctx.setActive("login");
  document.querySelector(".as-hint")?.remove();
  const next = params.get("next") || "/";
  const site = esc(socialSiteName());
  const asLogin = !!authConfig.as_login;
  // Какие способы входа включены в панели Anime Social: кнопка соцсети, форма почты или оба
  const social = _socialLogin();
  const password = siteState.login().password;
  const asError = _asLoginError(params.get("as"), socialSiteName());
  // Вошедшему в Anime Social — кнопка с его именем, остальным — сразу почта. Соцсеть отвечает быстро,
  // но ждать её дольше 0,7 секунды не будем: без ответа показываем кнопку без имени
  const asUser = social ? await Promise.race([_asHint(), new Promise(r => setTimeout(() => r(null), 700))]) : null;
  if (!location.pathname.startsWith("/login")) return;  // за время ожидания ушли на другую страницу
  const firstView = !social ? "mail" : !password ? "as" : (asUser === false && !asError) ? "mail" : "as";
  ctx.outlet.innerHTML = `
    <div class="auth">
      <aside class="auth__hero">
        <span class="auth__wordmark">AsoPlay</span>
        <div class="auth__hero-body">
          <h1 class="auth__headline">Аниме онлайн в русской озвучке</h1>
          <p class="auth__lead">Войдите аккаунтом ${site}: списки, история просмотра и оценки будут на всех ваших устройствах.</p>
        </div>
        <nav class="auth__links" aria-label="Ссылки">
          <a href="${esc(socialSiteUrl())}" target="_blank" rel="noopener">${site}</a>
          <a href="/">Каталог без входа</a>
        </nav>
      </aside>
      <div class="auth__main">
        <div class="auth__box">
          <div class="auth__brand">
            <span class="auth__wordmark">AsoPlay</span>
            <p class="auth__brand-lead">Аниме онлайн в русской озвучке</p>
          </div>
          <h2 class="auth__title">Вход</h2>
          ${!social && !password ? `<div class="ed-note ed-note--warning" role="status"><i class="fas fa-lock" aria-hidden="true"></i><div>Вход сейчас выключен. Попробуйте чуть позже.</div></div>` : ""}
          ${social ? `
          <div class="auth-view" data-auth-view="as" ${firstView === "as" ? "" : "hidden"}>
            <p class="auth__sub">${asUser ? `Вы уже вошли в ${site}: продолжите под этим аккаунтом.` : `Если вы уже вошли в ${site}, вход займёт одно нажатие.`}</p>
            <a class="ed-btn ed-btn--primary ed-btn--lg ed-btn--block auth-as" href="${esc(_asLoginUrl(next))}">${asUser
              ? `${_avatarHtml({ name: _asUserName(asUser) }, "auth-as__ava")}<span class="auth-as__label">Продолжить как ${esc(_asUserName(asUser))}</span>`
              : `<i class="fas fa-right-to-bracket" aria-hidden="true"></i><span class="auth-as__label">Войти через ${site}</span>`}</a>
            ${asError ? `<div class="ed-note ed-note--danger auth-as-error" role="alert"><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div>${esc(asError)}</div></div>` : ""}
            ${password ? `<button type="button" class="auth-switch" data-auth-switch="mail">Войти через почту</button>` : ""}
          </div>` : ""}
          ${password ? `
          <div class="auth-view" data-auth-view="mail" ${firstView === "mail" ? "" : "hidden"}>
            <p class="auth__sub">${asLogin ? "Почта" : "Логин"} и пароль те же, что в ${site}. Регистрация проходит на сайте соцсети.</p>
            <form class="ed-form auth-form" id="avLoginForm" autocomplete="on" novalidate>
              <div class="ed-field">
                <label class="ed-field__label" for="avLoginInput">${asLogin ? "Электронная почта" : "Логин или электронная почта"}</label>
                <div class="ed-field__wrap"><input class="ed-input" type="${asLogin ? "email" : "text"}" name="login" id="avLoginInput" autocomplete="username" autocapitalize="off" spellcheck="false" required ${firstView === "mail" ? "autofocus" : ""} /></div>
              </div>
              <div class="ed-field">
                <label class="ed-field__label" for="avLoginPass">Пароль</label>
                <div class="ed-field__wrap">
                  <input class="ed-input ed-input--action" type="password" name="password" id="avLoginPass" autocomplete="current-password" required />
                  <button type="button" class="ed-field__action" id="avPassToggle" aria-controls="avLoginPass" aria-pressed="false">Показать</button>
                </div>
              </div>
              <div class="ed-note ed-note--danger auth-error" id="avLoginErr" role="alert" ${asError && !social ? "" : "hidden"}><i class="fas fa-circle-exclamation" aria-hidden="true"></i><div id="avLoginErrText">${social ? "" : esc(asError)}</div></div>
              <button type="submit" class="ed-btn ed-btn--primary ed-btn--lg ed-btn--block auth-submit">Войти</button>
            </form>
            ${social ? `<button type="button" class="auth-switch" data-auth-switch="as">Войти через ${site}</button>` : ""}
          </div>` : ""}
          <p class="auth__switch">Нет аккаунта? <a class="auth-link" href="${esc(registerUrl())}" target="_blank" rel="noopener">Создать в ${site}</a></p>
        </div>
      </div>
    </div>`;
  if (asUser) _upgradeAvatars(ctx.outlet, _asUserAvatar(asUser));
  ctx.outlet.querySelectorAll("[data-auth-switch]").forEach(btn => btn.addEventListener("click", () => {
    const view = btn.dataset.authSwitch;
    ctx.outlet.querySelectorAll("[data-auth-view]").forEach(box => { box.hidden = box.dataset.authView !== view; });
    (view === "mail" ? document.querySelector("#avLoginInput") : document.querySelector(".auth-as"))?.focus();
  }));
  const pass = document.querySelector("#avLoginPass");
  document.querySelector("#avPassToggle")?.addEventListener("click", (e) => {
    const show = pass.type === "password";
    pass.type = show ? "text" : "password";
    e.currentTarget.textContent = show ? "Скрыть" : "Показать";
    e.currentTarget.setAttribute("aria-pressed", String(show));
  });
  document.querySelector("#avLoginForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const err = document.querySelector("#avLoginErr");
    const submit = e.target.querySelector(".auth-submit");
    err.hidden = true;
    const fd = new FormData(e.target);
    submit.classList.add("is-loading");
    try {
      await login(fd.get("login").toString().trim(), fd.get("password").toString());
      // Шаг после входа: запись /login заменяется — «Назад» уводит туда, откуда пришли ко входу
      ctx.nav(next && next.startsWith("/") ? next : "/", { replace: true });
    } catch (exc) {
      err.hidden = false;
      document.querySelector("#avLoginErrText").textContent = _loginErrorMessage(exc);
    } finally {
      submit.classList.remove("is-loading");
    }
  });
}
