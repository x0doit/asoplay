/*
 * Общие куски интерфейса аккаунта: окно EDDAS (по центру или лист снизу), подтверждение с обратным отсчётом,
 * числа словами, шапка страницы, аватары, адрес профиля, заглушка приватности и «N минут назад» словами
 * соцсети.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { SheetDrag } from "../shared/sheet-drag.js";
import { esc } from "./context.js";
import { screenElement } from "../shared/screen.js";

/** Аватар EDDAS: буквы имени, пока не загрузилась картинка, — заблокированное или пропавшее фото не покажет
 *  значок битой картинки */
export function _avatarHtml(user, size = "") {
  const name = user.name || user.handle || "А";
  const letter = Array.from(name.trim())[0]?.toUpperCase() || "А";
  return `<span class="ed-ava${size ? ` ${size}` : ""}" data-account-avatar><span class="ed-ava__initials">${esc(letter)}</span></span>`;
}

/** Подгружает картинку url (без referrer) и после загрузки ставит <img> во все [data-account-avatar]
 *  внутри root; пустой url или сбой загрузки — остаются инициалы. */
export function _upgradeAvatars(root, url) {
  if (!url) return;
  const probe = new Image();
  probe.referrerPolicy = "no-referrer";
  probe.onload = () => {
    root.querySelectorAll("[data-account-avatar]").forEach(box => {
      box.innerHTML = `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer" />`;
    });
  };
  probe.src = url;
}

/** Разметка заметки с замком .ed-note.privacy-gate (скрыто приватностью) с текстом text;
 *  extraClass — дополнительный класс. */
export function _privacyGate(text, extraClass = "") {
  return `<div class="ed-note privacy-gate${extraClass ? ` ${extraClass}` : ""}"><i class="fas fa-lock" aria-hidden="true"></i><div>${esc(text)}</div></div>`;
}

/** Путь к профилю: user.profile_path, иначе /@handle, без handle — /@profile<id>. */
export function _profilePath(user) {
  return user.profile_path || ("/@" + (user.handle || ("profile" + user.id)));
}

/** Окно EDDAS: по центру на широком экране, на телефоне — лист снизу, который смахивают пальцем. scroll —
 *  селектор списка внутри, который прокручивается под пальцем (лист тогда тянется, только когда список у верха) */
export function _openDialog(className, inner, { onClose, label, scroll } = {}) {
  const wrap = document.createElement("div");
  wrap.className = `av-dialog ${className}`;
  wrap.innerHTML = `
    <div class="av-dialog__scrim" data-dialog-close></div>
    <div class="ed-dialog av-dialog__panel" role="dialog" aria-modal="true" ${label ? `aria-labelledby="${label}"` : ""}>
      <div class="app-sheet__grip av-dialog__grip" aria-hidden="true"></div>
      ${inner}
    </div>`;
  const opener = document.activeElement;
  const previousOverflow = document.body.style.overflow;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey);
    document.body.style.overflow = previousOverflow;
    wrap.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    onClose?.();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  wrap.addEventListener("click", (e) => { if (e.target.closest("[data-dialog-close]")) close(); });
  document.addEventListener("keydown", onKey);
  // Во весь экран видно только раскрытое (карточка плеера с чатом) — окно кладётся туда; раскрыт чужой кадр — в body
  const fs = screenElement();
  (fs && fs.tagName !== "IFRAME" ? fs : document.body).appendChild(wrap);
  document.body.style.overflow = "hidden";
  const panel = wrap.querySelector(".av-dialog__panel");
  SheetDrag.bind(panel, {
    scrim: wrap.querySelector(".av-dialog__scrim"),
    active: () => window.matchMedia("(max-width: 767px)").matches,
    close,
    scroll,
  });
  (panel.querySelector("[autofocus]") || panel.querySelector(".ed-btn, button"))?.focus({ preventScroll: true });
  return { el: wrap, close };
}

/** Форма слова для числа n: forms — для 1, 2–4 и 5+ («тайтл», «тайтла», «тайтлов»); 11–19 — третья. */
export function _plural(n, forms) {
  const a = Math.abs(n) % 100, b = a % 10;
  return forms[a > 10 && a < 20 ? 2 : b === 1 ? 0 : b >= 2 && b <= 4 ? 1 : 2];
}

/** HTML шапки раздела (.page-head): заголовок title и подзаголовок sub экранируются, actions —
 *  готовая разметка кнопок; пустые sub и actions не выводятся. */
export function _pageHead(title, sub = "", actions = "") {
  return `
    <div class="page-head">
      <div class="page-head__text">
        <h1 class="page-head__title">${esc(title)}</h1>
        ${sub ? `<p class="page-head__sub">${esc(sub)}</p>` : ""}
      </div>
      ${actions ? `<div class="page-head__actions">${actions}</div>` : ""}
    </div>`;
}

/** Показывает модалку «Вы уверены?». Кнопка «Да» становится доступной только
 *  после обратного отсчёта (по ТЗ — 5 сек). Полезно для разрушительных
 *  операций: пользователь успевает одуматься, чтобы не кликнуть случайно. */
export function confirmWithCountdown({
  title = "Подтверждение",
  body  = "",
  countdownSec = 5,
  yesLabel = "Да",
  noLabel = "Отмена",
  onConfirm,
}) {
  let tick = 0;
  const dialog = _openDialog("confirm-overlay", `
    <h2 class="ed-dialog__title" id="avConfirmTitle">${esc(title)}</h2>
    <p class="ed-dialog__text">${esc(body)}</p>
    <div class="ed-dialog__actions">
      <button type="button" class="ed-btn ed-btn--ghost" id="avConfirmNo" data-dialog-close autofocus>${esc(noLabel)}</button>
      <button type="button" class="ed-btn ed-btn--danger confirm-yes" id="avConfirmYes" disabled>
        <span class="confirm-yes-label">${esc(yesLabel)}</span>
        <span class="confirm-countdown" id="avConfirmTimer">(${countdownSec})</span>
      </button>
    </div>`, { label: "avConfirmTitle", onClose: () => clearInterval(tick) });
  const wrap = dialog.el;

  let remaining = countdownSec;
  const timerEl = wrap.querySelector("#avConfirmTimer");
  const yesBtn = wrap.querySelector("#avConfirmYes");
  const labelEl = wrap.querySelector(".confirm-yes-label");

  tick = setInterval(() => {
    remaining -= 1;
    if (remaining <= 0) {
      clearInterval(tick);
      timerEl.textContent = "";
      yesBtn.disabled = false;
      yesBtn.classList.add("ready");
      labelEl.textContent = yesLabel;
    } else {
      timerEl.textContent = `(${remaining})`;
    }
  }, 1000);

  yesBtn.addEventListener("click", async () => {
    if (yesBtn.disabled) return;
    yesBtn.classList.add("is-loading");
    try { if (onConfirm) await onConfirm(); } finally { dialog.close(); }
  });
}
const AGO_UNITS = [
  [31_570_560, ["год", "года", "лет"]],
  [2_630_880, ["месяц", "месяца", "месяцев"]],
  [604_800, ["неделю", "недели", "недель"]],
  [86_400, ["день", "дня", "дней"]],
  [3_600, ["час", "часа", "часов"]],
  [60, ["минуту", "минуты", "минут"]],
];

/** Как «был в сети 5 минут назад» на сайте соцсети */
export function _ago(unixSeconds) {
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - unixSeconds);
  for (const [len, forms] of AGO_UNITS) {
    if (diff >= len) { const n = Math.floor(diff / len); return `${n} ${_plural(n, forms)} назад`; }
  }
  return "только что";
}
