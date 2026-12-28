/*
 * Разметка и тексты окна «Поделиться» (js/account/repost.js): вкладки «На своей стене» и «В сообщении», строки
 * списка, предпросмотр карточки, итог. Разметка и подписи — с окна «Поделиться» сайта соцсети (wall/shareBox.tpl,
 * wall/repost_chat.tpl и его тексты feed.share.*), карточка — с его wall/card.tpl; почему не ушло — его же слова, а
 * для отказов, которых на сайте нет, — короткие свои.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { esc } from "./context.js";
import { _plural } from "./ui.js";

// Значок сайта в предпросмотре карточки: у соцсети там значок клиента из её панели
const ICON = "/design/EDDAS/img/icons/favicon-32.png";

// Почему не ушло: слова сайта (feed.share.why_*) для отказов соцсети и остановки рассылки сервером
const WHY = {
  privacy: "не принимает сообщения", friends: "не принимает сообщения", blacklist: "ограничил доступ",
  blacklisted: "ограничил доступ", blocked: "страница заблокирована", banned: "страница заблокирована",
  peer_banned: "страница заблокирована", peer_deleted: "профиль удалён", not_member: "вы не в беседе",
  flood: "слишком много сообщений подряд",
};

/** «Отправлено» или «Отправлено в N переписку / переписки / переписок» — формы сайта (feed.share.sent_to). */
export function _sentText(n) {
  return n === 1 ? "Отправлено" : `Отправлено в ${n} ${_plural(n, ["переписку", "переписки", "переписок"])}`;
}

/** «За раз — не больше N переписок» — формы сайта (feed.share.max): 1 и 21 — «переписки», остальные — «переписок». */
export function _maxText(max) {
  return `За раз — не больше ${max} ${_plural(max, ["переписки", "переписок", "переписок"])}`;
}

/** Причина для «Не отправлено: Имя — причина» по коду из failed ответа /send; to — «u17» или «t4». */
export function _why(to, reason, site) {
  if (reason === "not_found") return to[0] === "t" ? "вы не в беседе" : "нет такого пользователя";
  if (reason === "unavailable") return `${site} не отвечает`;
  if (reason === "unlinked") return `связь с ${site} потеряна`;
  return WHY[reason] || "ошибка";
}

/** Текст ошибки запроса окна: нет связи с нашим сервером, связь с соцсетью потеряна, лимит; другой 4xx (400, 403,
 *  404, 451) — «нельзя опубликовать»; 5xx — общий текст: 503 бывает и от соцсети, и от каталога тайтлов. */
export function _failText(exc, site) {
  if (!exc || !exc.status) return "Нет связи с сервером.";
  if (exc.status === 409) return `Связь с ${site} потеряна: войдите через ${site} ещё раз.`;
  if (exc.status === 429) return "Слишком много подряд. Подождите немного и попробуйте снова.";
  if (exc.status >= 400 && exc.status < 500) return "Сейчас это нельзя опубликовать.";
  return "Не получилось. Попробуйте чуть позже.";
}

/** Буквы вместо аватара: первые буквы двух первых слов имени. */
function _initials(name) {
  return String(name || "").trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0)).join("").toUpperCase();
}

/** Строка списка «В сообщении» — разметка wall/repost_chat.tpl сайта: аватар или буквы, имя, подпись, отметка;
 *  кому писать нельзя — неактивна с подписью «Не принимает сообщения». */
function _row(item) {
  const sub = item.talk ? "Беседа" : item.can_send ? "" : "Не принимает сообщения";
  const ava = item.avatar
    ? `<img src="${esc(item.avatar)}" alt="" loading="lazy" decoding="async">` : esc(_initials(item.name));
  return `<button type="button" class="repost-chat" data-to="${esc(item.to)}" ` +
    `data-search="${esc(String(item.name).toLowerCase())}" aria-pressed="false"${item.can_send ? "" : " disabled"}>` +
    `<span class="repost-chat__ava${item.talk ? " is-talk" : ""}" aria-hidden="true">${ava}</span>` +
    `<span class="repost-chat__body"><span class="repost-chat__name">${esc(item.name)}</span>` +
    `${sub ? `<span class="repost-chat__sub">${sub}</span>` : ""}</span>` +
    `<span class="repost-chat__check" aria-hidden="true"><i class="fas fa-check"></i></span></button>`;
}

/** Предпросмотр карточки, которую сервер приложит к записи и сообщениям (card из /targets), — разметка карточки
 *  сайта (wall/card.tpl, вид «Ж»): кадр 16:9, значок и имя сайта, название, метки, кнопка, описание; msg — узкая,
 *  как в сообщении. Только показ: не ссылка и не кнопка. */
function _card(card, msg) {
  const chips = (card.badge ? `<span class="repost-card__chip is-on">${esc(card.badge)}</span>` : "") +
    (card.facts || []).map((f) => `<span class="repost-card__chip">${esc(f)}</span>`).join("");
  const frame = card.image
    ? `<span class="repost-card__frame"><img src="${esc(card.image)}" alt="" decoding="async"></span>` : "";
  return `<div class="repost-card${msg ? " repost-card--msg" : ""}">${frame}` +
    `<span class="repost-card__info"><span class="repost-card__site"><img src="${ICON}" alt="" width="16" ` +
    `height="16">AsoPlay</span><span class="repost-card__title">${esc(card.title)}</span>` +
    (chips ? `<span class="repost-card__chips">${chips}</span>` : "") +
    `<span class="ed-btn ed-btn--primary ed-btn--sm repost-card__btn"><i class="fas fa-play" aria-hidden="true"></i>` +
    `${esc(card.action || "Открыть")}</span>` +
    (card.description ? `<span class="repost-card__descr">${esc(card.description)}</span>` : "") + "</span></div>";
}

/** Вкладка «В сообщении»: поиск, список, поле, предпросмотр, «Выбрано» и «Отправить»; никого нет — пустое состояние
 *  сайта. */
function _msgPane(data) {
  if (!data.items.length) {
    return `<div class="ed-empty"><div class="ed-empty__icon"><i class="fas fa-comments" aria-hidden="true"></i></div>
      <div class="ed-empty__title">Пока некому отправить</div>
      <div class="ed-empty__text">Здесь появятся ваши диалоги, беседы и друзья.</div></div>`;
  }
  return `<div class="ed-search repost-box__search"><i class="fas fa-search ed-search__icon" aria-hidden="true"></i>
      <input class="ed-search__input" type="search" id="avRepostFind" placeholder="Поиск по диалогам и друзьям"
        aria-label="Поиск по диалогам и друзьям" autocomplete="off" spellcheck="false"></div>
    <div class="repost-box__chats" role="group" aria-label="Кому отправить">${data.items.map(_row).join("")}</div>
    <div class="repost-box__none" hidden>Никого не нашлось</div>
    <div class="ed-field"><label class="ed-field__label" for="avRepostMsg">Сообщение</label>
      <textarea class="ed-textarea" id="avRepostMsg" rows="2" maxlength="${data.text_max.message}"
        placeholder="Необязательно: несколько слов к ссылке"></textarea></div>
    <div class="ed-field__note is-error" id="avRepostMsgNote" role="alert"></div>
    ${_card(data.card, true)}
    <div class="ed-dialog__actions"><span class="repost-box__picked" aria-live="polite"></span>
      <button type="button" class="ed-btn ed-btn--ghost" data-dialog-close>Отмена</button>
      <button type="button" class="ed-btn ed-btn--primary" id="avRepostSend" disabled>Отправить</button></div>`;
}

/** Окно целиком: заголовок, вкладки и обе вкладки; «На своей стене» — комментарий и карточка, как она появится на
 *  стене. Строка кнопок каждой вкладки прилипает к низу окна (css/overlay/05-repost-card.css). */
export function _html(data, ep) {
  return `<button type="button" class="ed-iconbtn av-dialog__close" aria-label="Закрыть" title="Закрыть"
      data-dialog-close><i class="fas fa-xmark" aria-hidden="true"></i></button>
    <h2 class="ed-dialog__title" id="avRepostTitle">${ep ? `Поделиться серией ${ep}` : "Поделиться"}</h2>
    <div class="repost-box">
      <div class="ed-tabs ed-tabs--line repost-box__tabs" role="tablist" aria-label="Где поделиться">
        <button type="button" class="ed-tabs__item is-active" role="tab" aria-selected="true"
          data-repost-tab="wall">На своей стене</button>
        <button type="button" class="ed-tabs__item" role="tab" aria-selected="false"
          data-repost-tab="msg">В сообщении</button></div>
      <div class="repost-box__pane" role="tabpanel" data-repost-pane="wall">
        <div class="ed-field"><label class="ed-field__label" for="avRepostText">Комментарий</label>
          <textarea class="ed-textarea" id="avRepostText" rows="3" maxlength="${data.text_max.wall}"
            placeholder="Необязательно: что вы об этом думаете"></textarea></div>
        ${_card(data.card, false)}
        <div class="ed-field__note is-error" id="avRepostWallNote" role="alert"></div>
        <div class="ed-dialog__actions">
          <button type="button" class="ed-btn ed-btn--ghost" data-dialog-close>Отмена</button>
          <button type="button" class="ed-btn ed-btn--primary" id="avRepostPublish">Опубликовать у себя</button></div>
      </div>
      <div class="repost-box__pane" role="tabpanel" data-repost-pane="msg" hidden>${_msgPane(data)}</div>
    </div>`;
}

/** Итог в окне, как у «Написать»: что ушло, кому не ушло, «Открыть запись» (если есть адрес) и «Готово». */
export function _doneHtml(text, failed, url) {
  const open = url
    ? `<a class="ed-btn ed-btn--secondary" href="${esc(url)}" target="_blank" rel="noopener">Открыть запись</a>` : "";
  return `<div class="ed-note repost-box__done" role="status"><i class="fas fa-circle-check" aria-hidden="true"></i>
      <div>${esc(text)}</div></div>
    ${failed ? `<div class="ed-note ed-note--danger repost-box__done" role="alert">
      <i class="fas fa-circle-exclamation" aria-hidden="true"></i><div>${esc(failed)}</div></div>` : ""}
    <div class="ed-dialog__actions">${open}
      <button type="button" class="ed-btn ed-btn--primary" data-dialog-close autofocus>Готово</button></div>`;
}
