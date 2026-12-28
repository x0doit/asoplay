/*
 * Живое соединение вкладки с сервером AsoPlay (WebSocket /ws: core/api/sections/realtime.py и
 * core/functions/realtime.py) вместо опроса по таймеру. Вкладка сообщает, на экране ли она и что играет в плеере, —
 * только когда это меняется; сервер присылает состояние (источники, остывающие, решения панели) и события друзей.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Страница слушает их на document:
 *   av:status          {ok, sources, cooling, site}       — при подключении и при изменении (site — решения панели)
 *   av:hello           {user_id}                          — подключились: кем сервер считает вкладку (null — гостем)
 *   av:presence        {user, on_asoplay, watching}       — друг зашёл на AsoPlay, вышел, начал или перестал смотреть
 *   av:social-presence {user_id, online_where, last_seen} — друг зашёл в Anime Social или вышел оттуда
 *   av:friendship      {user_id, status}                  — дружба изменилась (заявка, принята, удалена)
 *   av:friend-deleted  {user_id}                          — друг сам удалил аккаунт: «Профиль удалён»
 *   av:friend-lists    {user_id, items | hidden}          — списки друга сменились ({mal_id, status}) или он их скрыл
 *   av:lists           {items, activity?}                 — смена записей списков: уборка, досмотр, прогресс, вручную
 *   av:settings        {settings | privacy}               — свои настройки или приватность сменились
 *   av:personal        {what, mal_id, …, activity}        — своя оценка, озвучка на тайтле или прогресс сменились
 *   av:session-ended   {reason}                           — вход закрыт: выход в другой вкладке, блокировка или
 *                                                           (reason: account_deleted) человек сам удалил аккаунт
 *   av:me              {user}                             — имя, адрес страницы или аватар сменились в соцсети
 *   av:counters        {messages, notifications, friend_requests} — новое в соцсети: колокольчик в шапке
 *   av:comment         {object, comment_id, thread, moment, action, likes_count, comment} — событие ветки, на
 *                                                           которую подписан чат; comment — новый в виде гостя
 *   av:episodes        {mal_id, episode}                  — у тайтла, на который подписана страница, вышла серия
 *   av:skips           {mal_id, episode, kind, dub}       — у серии, на которую подписан плеер, новые края пропуска
 *   av:link            {up, failures}                     — соединение есть / его нет столько попыток подряд
 * Обрыв соединение переживает само: переподключается с растущей паузой, сразу — при возврате сети и когда вкладка
 * снова на экране (живое пингует, если её не было на экране от 10 с: повисшее видно за 10 с). Как на сайте соцсети,
 * вкладка без действий человека 5 минут перестаёт держать его «в сети» — если только у неё не играет плеер.
 */

const PING_EVERY = 30_000;
const PONG_WAIT = 10_000;
const WATCH_CHECK_EVERY = 15_000;
const IDLE_AFTER = 5 * 60_000;
// Кадры сервера, что страница слушает событиями document (список — в шапке): тип кадра → av:тип, «_» → «-»
const FRAME_EVENTS = new Map(["presence", "social_presence", "friendship", "friend_deleted", "friend_lists", "lists",
  "me", "counters", "comment", "episodes", "settings", "personal", "skips",
].map((type) => [type, `av:${type.replaceAll("_", "-")}`]));

let backend = "";
export let watchingNow = () => null;  // что играет здесь: watching() из start — presenceWatching (js/app.js)
let ws = null;
let failures = 0;
let retryTimer = 0;
let pingTimer = 0;
let pongTimer = 0;
let started = false;
let sentVisible = null;
let hiddenAt = 0;  // когда вкладка ушла с экрана: при возврате пинг — только после отсутствия от PONG_WAIT
let sentWatching = "null";
let lastActivity = Date.now();
let commentObjects = [];

/** Адрес /ws сервера (backend или этот сайт): https → wss, http → ws. */
function _url() {
  const u = new URL("/ws", backend || location.origin);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  return u.href;
}

/** Событие name с detail на document — его слушает страница. */
function _emit(name, detail) {
  document.dispatchEvent(new CustomEvent(name, { detail }));
}

/** Отправить кадр, если соединение открыто; ушёл ли он. */
function _send(frame) {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(frame));
  return true;
}

/** «На экране» для сервера: вкладка видна и человек что-то делал последние 5 минут или у него играет плеер */
function _here() {
  return document.visibilityState === "visible" && (Date.now() - lastActivity < IDLE_AFTER || !!watchingNow());
}

/** Сообщить серверу, «на экране» ли вкладка, — только когда это изменилось. */
function _sendVisible() {
  const visible = _here();
  if (visible !== sentVisible && _send({ type: "visible", value: visible })) sentVisible = visible;
}

/** Действие человека: после 5 минут без действий вкладка снова «на экране». */
function _onActivity() {
  const was = Date.now() - lastActivity >= IDLE_AFTER;
  lastActivity = Date.now();
  if (was) _sendVisible();
}

/** Что играет — сообщаем серверу только при изменении: заиграл другой тайтл, перестал играть */
export function refreshWatching() {
  const w = watchingNow();
  const key = w ? JSON.stringify([w.mal_id, w.title]) : "null";
  if (key === sentWatching) return;
  if (_send(w ? { type: "watching", mal_id: w.mal_id, title: w.title } : { type: "watching", mal_id: null })) sentWatching = key;
}

/** Пинг, пока вкладка видна; нет ответа 10 с — повисло (сон ноутбука, смена сети): закрыть, onclose переподключит. */
function _ping() {
  if (document.visibilityState !== "visible" || !_send({ type: "ping" })) return;
  clearTimeout(pongTimer);
  pongTimer = setTimeout(() => ws?.close(), PONG_WAIT);
}

/** Подключиться через delay мс; прежний таймер отменяется. */
function _schedule(delay) {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(_connect, delay);
}

/** Открыть соединение, если его нет. На открытии — состояние вкладки и подписка чата заново; кадры сервера —
 *  события на document; закрытие с кодом 4001 — av:session-ended и сразу заново, уже гостем; иначе — повтор. */
function _connect() {
  clearTimeout(retryTimer);
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  let sock;
  try { sock = new WebSocket(_url()); } catch (_) { _scheduleRetry(); return; }
  ws = sock;
  sock.onopen = () => {
    failures = 0;
    sentVisible = null;
    sentWatching = "null";
    _emit("av:link", { up: true, failures: 0 });
    _sendVisible();
    refreshWatching();
    if (commentObjects.length) _send({ type: "comments.watch", objects: commentObjects });
    clearInterval(pingTimer);
    pingTimer = setInterval(_ping, PING_EVERY);
  };
  sock.onmessage = (e) => {
    let frame;
    try { frame = JSON.parse(e.data); } catch (_) { return; }
    if (frame.type === "pong") { clearTimeout(pongTimer); return; }
    if (frame.type === "hello" || frame.type === "status") {
      if (frame.status) _emit("av:status", frame.status);
      if (frame.type === "hello") _emit("av:hello", { user_id: frame.user_id ?? null });
      return;
    }
    const name = FRAME_EVENTS.get(frame.type);
    if (name) _emit(name, frame);
  };
  sock.onclose = (e) => {
    if (ws !== sock) return;
    ws = null;
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
    // 4001 — вход закрыт (выход в другой вкладке, блокировка, удаление аккаунта — reason account_deleted):
    // страница узнаёт об этом, а соединение сразу открывается заново — уже гостем
    if (e.code === 4001) { _emit("av:session-ended", { reason: e.reason || "" }); _schedule(0); return; }
    // 1012 — сервер меняет процесс: вкладки к новому — случайно за 0,3–3 с, а не все разом через секунду
    _scheduleRetry(e.code === 1012 ? 300 + Math.random() * 2700 : undefined);
  };
}

/** Ещё одна неудачная попытка: av:link {up: false} и повтор через delay или с растущей паузой. */
function _scheduleRetry(delay) {
  failures += 1;
  _emit("av:link", { up: false, failures });
  // 1, 2, 4… до 30 секунд; если соединение не поднимается совсем (его режет прокси) — раз в 5 минут
  _schedule(delay ?? (failures > 10 ? 300_000 : Math.min(30_000, 1000 * 2 ** (failures - 1))));
}

/** Ключи на экране — тайтл страницы и ветка чата серии: сервер шлёт кадры «comment» и «episodes» только по ним; после
 *  переподключения — подписка заново, пропущенное за обрыв чат перечитывает сам (av:link) */
export function watchComments(objects) {
  commentObjects = Array.isArray(objects) ? objects.slice(0, 2) : [];
  _send({ type: "comments.watch", objects: commentObjects });
}

/** Запустить соединение, один раз на вкладку: backendUrl — адрес сервера, watching() — что играет в плеере
 *  ({mal_id, title} или null). Повторный вызов меняет только их. */
export function start({ backendUrl = "", watching } = {}) {
  backend = backendUrl;
  if (typeof watching === "function") watchingNow = watching;
  if (started) return;
  started = true;
  document.addEventListener("visibilitychange", () => {
    _sendVisible();
    if (document.visibilityState !== "visible") { hiddenAt = Date.now(); return; }
    if (!ws) _connect(); else if (Date.now() - hiddenAt >= PONG_WAIT) _ping();
  });
  window.addEventListener("online", () => { if (!ws) _connect(); });
  for (const type of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"]) {
    window.addEventListener(type, _onActivity, { passive: true, capture: true });
  }
  // Сигналы плеера и действия человека — локальные: раз в 15 секунд сверяем, не перестал ли играть плеер
  // и не ушёл ли человек от экрана, — без запросов к серверу
  setInterval(() => { refreshWatching(); _sendVisible(); }, WATCH_CHECK_EVERY);
  _connect();
}

/** Вход или выход: у соединения меняется человек — подключаемся заново с новой cookie */
export function restart() {
  if (!started) return;
  const old = ws;
  ws = null;
  clearInterval(pingTimer);
  clearTimeout(pongTimer);
  if (old) { old.onclose = null; old.close(); }
  failures = 0;
  _connect();
}
