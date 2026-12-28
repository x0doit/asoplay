/*
 * Окно «только для вошедших» для гостя (openGate, closeGate) и его тексты под каждое действие.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { _socialLogin, registerUrl, socialSiteName, esc } from "./context.js";
import { _openDialog } from "./ui.js";
import { _asLoginUrl } from "./as-hint.js";

let _gateEl = null;

/** Окно «только для вошедших» с текстами _gateCopy(kind): «Создать аккаунт» (регистрация в соцсети,
 *  новая вкладка) и «Войти через …» (/auth/as/start с возвратом сюда), а при выключенном входе
 *  через соцсеть — «Войти» (/login). Прежнее окно закрывается, новое запоминается в _gateEl. */
export function openGate(kind) {
  const copy = _gateCopy(kind);
  closeGate();
  const social = _socialLogin();
  const loginAction = social
    ? `<a class="ed-btn ed-btn--primary" href="${esc(loginHref())}" autofocus>Войти через ${esc(socialSiteName())}</a>`
    : `<a class="ed-btn ed-btn--primary" href="/login" data-dialog-close autofocus>Войти</a>`;
  const dialog = _openDialog("gate-overlay", `
    <button type="button" class="ed-iconbtn av-dialog__close gate-close" aria-label="Закрыть" title="Закрыть" data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avGateTitle">${esc(copy.title)}</h2>
    <p class="ed-dialog__text">${copy.body}</p>
    <ul class="gate-points">
      ${copy.points.map(p => `<li><i class="fas fa-check" aria-hidden="true"></i>${esc(p)}</li>`).join("")}
    </ul>
    <div class="ed-dialog__actions${social ? " gate-actions--stack" : ""}">
      <a class="ed-btn ed-btn--secondary" href="${esc(registerUrl())}" target="_blank" rel="noopener">Создать аккаунт</a>
      ${loginAction}
    </div>`, { label: "avGateTitle", onClose: () => { _gateEl = null; } });
  _gateEl = dialog;
}

/** Адрес «Войти» для гостя: через соцсеть с возвратом сюда (/auth/as/start), а при выключенном входе через соцсеть —
 *  /login. Им же входит окно «Неточно?» (js/player/skip-fix.js) */
export function loginHref() {
  return _socialLogin() ? _asLoginUrl(location.pathname + location.search) : "/login";
}

/** Закрыть окно входа (_gateEl), если оно открыто; роутер (app/router.js) зовёт это на каждом переходе. */
export function closeGate() {
  if (_gateEl) { const gate = _gateEl; _gateEl = null; gate.close(); }
}

/** Тексты окна входа для kind (favorites, lists, settings, ratings, comments, history, watching,
 *  friends, repost, report, progress): { title, body, points }; body — HTML, openGate его не экранирует.
 *  Неизвестный kind — тексты favorites. */
function _gateCopy(kind) {
  const presets = {
    favorites: {
      title: "Избранное — только для вошедших",
      body: "После входа тайтлы, которые вы отметили звёздочкой, сохранятся в вашем аккаунте и будут доступны с любого устройства.",
      points: [
        "Синхронизация между устройствами",
        "Личный список, виден только вам",
        "Быстрый переход с любой страницы",
      ],
    },
    lists: {
      title: "Списки — только для вошедших",
      body: "Чтобы размечать тайтлы статусами «Смотрю», «В Планах», «Просмотрено» и т.д., нужна авторизация.",
      points: [
        "Статус в один клик со страницы аниме",
        "Авто-попадание в «Смотрю» после 10 минут",
        "Отдельный раздел «Списки» в аккаунте",
      ],
    },
    settings: {
      title: "Настройки — только для вошедших",
      body: "Настройки (приватность, автодобавление) хранятся в аккаунте — войдите, чтобы их менять.",
      points: ["Сохранение на сервере", "Общие для всех устройств"],
    },
    ratings: {
      title: "Оценки — для вошедших",
      body: "Чтобы ваша оценка сохранялась и показывалась рядом с публичным рейтингом MyAnimeList, нужна авторизация.",
      points: ["Сохраняется в вашем аккаунте", "Можно менять в любой момент"],
    },
    comments: {
      title: "Чат серии — для вошедших",
      body: "Писать в чат, отвечать и отмечать «Нравится» можно после входа.",
      points: ["Комментарий встаёт на минуту серии", "Об ответах приходит уведомление"],
    },
    history: {
      title: "История просмотра — для вошедших",
      body: "После входа сайт запомнит серию и позицию, на которой вы остановились, и продолжит с того же места на любом устройстве.",
      points: [
        "Продолжение с той же серии и минуты",
        "Отдельная страница «Смотрю»",
        "Работает даже после перезагрузки",
      ],
    },
    watching: {
      title: "Список «Смотрю» — для вошедших",
      body: "Чтобы отслеживать, что вы сейчас смотрите, и не терять место в серии — авторизуйтесь. Вся персональная история живёт в аккаунте.",
      points: ["Актуальный список сериалов", "Кнопка «Продолжить смотреть»"],
    },
    friends: {
      title: "Друзья — для вошедших",
      body: `Друзья приходят из ${esc(socialSiteName())}: после входа здесь видно, кто из них сейчас на AsoPlay, кто в сети и что смотрит.`,
      points: ["Кто на AsoPlay и что смотрит", `Кто в сети в ${socialSiteName()}`, "Друзья на странице тайтла"],
    },
    repost: {
      title: "«Поделиться» — для вошедших",
      body: `Поделиться в ${esc(socialSiteName())} можно после входа.`,
      points: ["На своей стене", "В диалогах и беседах"],
    },
    report: {
      title: "Жалобы — для вошедших",
      body: "Сообщить, что видео не работает, можно после входа — как и жалобы на сайте соцсети: так модераторы разберутся быстрее и без спама.",
      points: ["Модераторы видят серию, озвучку и источник", "Одна кнопка прямо в плеере"],
    },
    progress: {
      title: "Сохранение позиции — для вошедших",
      body: "Мы не храним позицию в серии для гостей — это было бы обманом: на другом устройстве она бы всё равно не работала. Войдите, чтобы сохранение было настоящим.",
      points: ["Позиция и выбранная серия", "Синхронизация между устройствами"],
    },
  };
  return presets[kind] || presets.favorites;
}
