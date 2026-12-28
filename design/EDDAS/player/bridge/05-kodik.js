/*
 * Мост плеера, часть 5 (только Kodik): во весь экран — карточка плеера на странице, с колонкой чата серии; странице —
 * видна ли панель Kodik.
 *
 * Автор: Чепела Даниэль Максимович.
 */
(() => {
  "use strict";
  if (!@@is_kodik_js@@ || window.parent === window) return;
  // Во весь экран раскрывает страница — карточку плеера с полосками и колонкой чата серии (js/chat/fullscreen.js), как
  // по кнопке нашего кадра (событие fullscreenrequest библиотеки): нажатие уходит странице сообщением
  // asoplay:fullscreen, она раскрывает карточку или выходит. Сам браузер страницу после Kodik на весь экран не пустит —
  // нажатие уходит на его просьбу. Кнопка полного экрана Kodik — как «Поделиться» (часть 4): нажатие до Kodik не
  // доходит, и его кнопка так и остаётся «развернуть». Его собственные просьбы (клавиша f, двойной клик) — тоже
  // странице. Ответ — только от окна страницы (её адресов у моста нет). Родной режим video на iPhone
  // (webkitEnterFullscreen) — как есть; Kodik уже сам во весь экран — его нажатия и вызовы как есть.
  // Кнопка Kodik не должна стать мёртвой: ответ failed — даже после «раскрыта» (страница отвечает сразу, а отказ
  // браузера приходит потом), молчание 600 мс (вкладка со старым кодом) или сбой самого перехвата — Kodik
  // раскрывается сам: его просьба — тем же вызовом, его кнопка — его коробка .main-box, как он раскрывается сам.
  // Отказ страницы нажатие не тратит.
  const proto = Element.prototype;
  const native = {};
  let pageFullscreen = false;
  let pending = null;
  let askTimer = 0;
  let askedAt = 0;
  let kodikEl = null;
  // Раскрыта ли страница, видно и по размеру кадра: рядом с колонкой чата кадр уже экрана, но во всю его высоту
  const screenSized = () => Math.abs(innerHeight - screen.height) < 8 && innerWidth > screen.width / 2;
  const ownScreen = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  const kodikBox = () => document.querySelector(".main-box") || document.querySelector(".flowplayer")
    || document.documentElement;
  const ownFullscreen = () => {
    const own = pending;
    pending = null;
    clearTimeout(askTimer);
    if (!own || ownScreen()) return;
    try {
      const result = native[own.name].apply(own.el, own.args);
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch (_) {}
  };
  // Одно нажатие — одна просьба: повтор в те же 300 мс (плееры, не увидев полного экрана сразу, просят ещё раз)
  // страница приняла бы за второе нажатие и вышла. own — как раскрыться самому, если страница не сможет; помнится до
  // ответа: «раскрыта» его не снимает — следом может прийти failed
  const ask = (own) => {
    const now = Date.now();
    if (now - askedAt < 300) return;
    askedAt = now;
    const leaving = pageFullscreen || screenSized();
    clearTimeout(askTimer);
    pending = own;
    window.parent.postMessage({ type: "asoplay:fullscreen" }, "*");
    if (!leaving) askTimer = setTimeout(() => { if (!screenSized()) ownFullscreen(); }, 600);
  };
  ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"].forEach((name) => {
    if (typeof proto[name] !== "function") return;
    native[name] = proto[name];
    proto[name] = function(...args) {
      try {
        if (ownScreen()) return native[name].apply(this, args);
        kodikEl = this;
        ask({ name, el: this, args });
        return name === "requestFullscreen" ? Promise.resolve() : undefined;
      } catch (_) {
        pending = null;
        clearTimeout(askTimer);
        return native[name].apply(this, args);
      }
    };
  });
  const boxCall = Object.keys(native)[0];
  if (boxCall) {
    document.addEventListener("click", (event) => {
      let button = null;
      try {
        button = event.target && event.target.closest ? event.target.closest(".fp-x-fullscreen, .fp-fullscreen") : null;
      } catch (_) {}
      if (!button || ownScreen()) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      const own = { name: boxCall, el: kodikBox(), args: [] };
      try { ask(own); } catch (_) { pending = own; ownFullscreen(); }
    }, true);
  }
  // Kodik запоминает полный экран, как только попросил (клавиша f, двойной клик): его кнопка — «выйти», а следующее
  // нажатие зовёт выход, которого у его документа нет. Попросил он — после ответа страницы ему то же fullscreenchange,
  // что браузер шлёт при выходе по Esc: его документ не во весь экран, и следующая просьба снова уйдёт странице
  const forget = () => {
    if (!kodikEl || ownScreen()) return;
    const target = kodikEl.isConnected ? kodikEl : document;
    ["fullscreenchange", "webkitfullscreenchange"].forEach((type) => {
      try { target.dispatchEvent(new Event(type, { bubbles: true })); } catch (_) {}
    });
  };
  window.addEventListener("message", (event) => {
    const data = event && event.data;
    if (event.source !== window.parent || !data || data.type !== "asoplay:fullscreen-state") return;
    pageFullscreen = data.on === true;
    clearTimeout(askTimer);
    if (data.failed === true) ownFullscreen();
    else forget();
  });

  // Значок чата во весь экран гаснет вместе с панелью Kodik, как с панелью нашего кадра (player/frame/05-page.js):
  // странице asoplay:controls {shown}. Панель Kodik (Flowplayer) спрятана, когда у корня .flowplayer есть is-playing
  // и is-mouseout — видео идёт, мышь не двигалась или ушла; движение (is-mouseover) или пауза (is-paused) — видна.
  // Корень Kodik строит после первого нажатия — он ищется при переменах документа. Запасной вид — «видна»: корня нет,
  // он пропал или наблюдение сломалось — значок не гаснет, чат доступен
  if (typeof MutationObserver !== "function") return;
  let controlsShown = null;
  let root = null;
  let rootWatch = null;
  let docWatch = null;
  const sendControls = (shown) => {
    if (shown === controlsShown) return;
    controlsShown = shown;
    try { window.parent.postMessage({ type: "asoplay:controls", shown }, "*"); } catch (_) {}
  };
  const stop = () => {
    try { if (rootWatch) rootWatch.disconnect(); } catch (_) {}
    try { if (docWatch) docWatch.disconnect(); } catch (_) {}
    root = null;
    sendControls(true);
  };
  const fromRoot = () => {
    const list = root.classList;
    sendControls(!(list.contains("is-playing") && list.contains("is-mouseout")));
  };
  const findRoot = () => {
    try {
      if (root && root.isConnected) return;
      rootWatch.disconnect();
      root = document.querySelector(".flowplayer.main-player") || document.querySelector(".flowplayer");
      if (!root) { sendControls(true); return; }
      rootWatch.observe(root, { attributes: true, attributeFilter: ["class"] });
      fromRoot();
    } catch (_) { stop(); }
  };
  try {
    sendControls(true);
    rootWatch = new MutationObserver(() => { try { fromRoot(); } catch (_) { stop(); } });
    docWatch = new MutationObserver(findRoot);
    docWatch.observe(document.documentElement, { childList: true, subtree: true });
    findRoot();
  } catch (_) { stop(); }
})();
