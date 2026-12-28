/*
 * Кадр библиотеки AsoPlayer. Наш кадр с меткой p=1 в адресе (FRAME_MARK, её ставит createIframe — js/player/frame.js)
 * сервер отдаёт кадром библиотеки (core/modules/player/frame_lib.py), если сборка у него есть, иначе — прежним
 * (player/frame/*.js). Какой пришёл, страница узнаёт по первому слову кадра: кадр библиотеки говорит hello своего
 * протокола (remoteHello из _onMessage, js/player/autonext.js) — тогда страница связывается с ним через
 * AsoPlayer.connect. Библиотека грузится лениво (js/player/library.js), заранее — с каждым нашим кадром (warmRemote);
 * не загрузилась — кадр играет сам, без страницы, а следующий кадр попробует снова. События кадра становятся
 * сообщениями прежнего кадра и идут тем же путём (_onMessage), а сообщения страницы прежнему кадру — командами кадра:
 * окно кадра для страницы (frameWindow) — заместитель с postMessage. Так страница одна для обоих кадров, пока прежний
 * не убран (шаг C). На ready — сначала громкость, качество и скорость из #asoplay адреса кадра (прежний кадр брал их
 * сам), затем frame-ready: что кадр умеет (can) и разметка кнопок потока Kodik (hostData.marks). Новый адрес или окно
 * кадра — связь заново, прежняя снимается (dropRemote).
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { asoPlayer } from "./library.js";

export const FRAME_MARK = "p=1";  // метка адреса нашего кадра: кадр библиотеки (тот же MARK в frame_lib.py)

const durationMessage = (d) => (d.duration > 0 ? [{ key: "kodik_player_duration_update", value: d.duration }] : []);

// События кадра библиотеки → сообщения прежнего кадра (как их шлёт player/frame/*.js); ready и contextmenu — ниже
const OLD_EVENTS = {
  timeupdate: (d) => [...durationMessage(d), { key: "kodik_player_time_update", value: d.time }],
  durationchange: durationMessage,
  play: () => [{ key: "kodik_player_play" }],
  pause: () => [{ key: "kodik_player_pause" }],
  ended: () => [{ key: "kodik_player_video_ended" }],
  volumechange: (d) => [{ key: "kodik_player_volume_change", value: { volume: d.volume, muted: d.muted } }],
  controls: (d) => [{ type: "asoplay:controls", shown: d.shown }],
  pointerdown: () => [{ type: "asoplay:player-pointerdown" }],
  fullscreenrequest: () => [{ type: "asoplay:fullscreen" }],
  snapshot: (d) => [{ ...d, type: "asoplay:screenshot" }],
  snapshoterror: (d) => [{ type: "asoplay:screenshot-error", message: d.message }],
  refresh: (d) => [{ type: "asoplay:frame-reload", time: d.time, why: d.reason, play: d.play, quality: d.quality,
    rate: d.rate }],
  refreshwish: (d) => [{ type: "asoplay:frame-reload-wish", play: d.play }],
  refreshcancel: () => [{ type: "asoplay:frame-reload-cancel" }],
  check: (d) => [{ type: "asoplay:frame-check", wait: d.wait }],
  failed: (d) => [{ type: "asoplay:frame-error", reason: d.reason, played: d.played }],
};

// Сообщения страницы прежнему кадру → команды кадра библиотеки; снимок — в frameCommand
const OLD_COMMANDS = new Map([
  ["asoplay:seek", (link, m) => link.seek(m.time)],
  ["asoplay:play", (link) => link.play().catch(() => {})],  // браузер не пустил показ без нажатия — на кадре ▶
  ["asoplay:fullscreen-state", (link, m) => link.fullscreenState({ on: m.on === true, failed: m.failed === true,
    own: m.own === true })],
  ["asoplay:frame-reload-no", (link) => link.refuse()],
  ["asoplay:frame-down", (link) => link.serverDown()],
  ["asoplay:frame-up", (link) => link.serverUp()],
  ["asoplay:key", (link, m) => link.press(m.key)],
]);

/** Что страница передала кадру после # (playerVolume.fragment, js/player/settings.js); нет или не читается — {} */
function readHandoff(src) {
  const match = /(?:^|&)asoplay=([^&]*)/.exec(String(src).split("#")[1] || "");
  try {
    const value = match ? JSON.parse(decodeURIComponent(match[1])) : null;
    return value && typeof value === "object" ? value : {};
  } catch (_) {
    return {};
  }
}

/** ready кадра: громкость, качество и скорость из #asoplay — как их брал прежний кадр (кадр, пересозданный по его
 *  просьбе, получает там качество и скорость прежнего, js/player/frame-reload.js), — затем frame-ready */
function readyMessages(remote, d) {
  const link = remote.link, handoff = readHandoff(remote.src);
  if (typeof handoff.volume === "number" && handoff.volume >= 0 && handoff.volume <= 1) {
    link.setVolume(handoff.volume);
    link.setMuted(handoff.muted === true);
  }
  if (typeof handoff.quality === "string" && handoff.quality) link.setQuality(handoff.quality);
  if (typeof handoff.rate === "number") link.setRate(handoff.rate);  // скорость вне 0,25–4 кадр не берёт
  const can = d.can && typeof d.can === "object" ? d.can : {};
  const message = { type: "asoplay:frame-ready", seek: can.seek === true, keys: can.keys === true,
    volumeKeys: can.volumeKeys === true, recover: can.recover === true };
  if (d.hostData && typeof d.hostData === "object") message.marks = d.hostData.marks;
  return [message];
}

/** Сообщение прежнего вида — в _onMessage от окна-заместителя, если связь ещё та и кадр тот же */
function feedOld(player, remote, message) {
  if (player.destroyed || player._remote !== remote || player._iframeEl !== remote.iframe) return;
  player._onMessage({ source: remote.shim, origin: "", data: message });
}

/** Событие кадра: ready, меню и панель — свои, остальное — по таблице OLD_EVENTS. Меню: кадр шлёт точку в
 *  координатах страницы, разбор прежнего кадра ждёт её в координатах кадра. Панель (её замер — у связи) — кнопкам
 *  поверх видео (onFramePanel), и на ready тоже */
function hearFrame(player, remote, name, data) {
  const d = data && typeof data === "object" ? data : {};
  if (player.destroyed || player._remote !== remote) return;
  remote.live = true;  // кадр ответил через порт: окно кадра для страницы теперь заместитель (frameWindow)
  if (name === "panelchange") {
    player._onFramePanel?.();
    return;
  }
  let messages;
  if (name === "ready") messages = readyMessages(remote, d);
  else if (name === "contextmenu") {
    const box = remote.iframe.getBoundingClientRect();
    messages = [{ type: "asoplay:player-context-menu", x: (Number(d.x) || 0) - box.left,
      y: (Number(d.y) || 0) - box.top }];
  } else messages = OLD_EVENTS[name](d);
  messages.forEach((message) => feedOld(player, remote, message));
  if (name === "ready") player._onFramePanel?.();  // панель кадра стала видна странице
}

/** Сообщение страницы прежнему кадру — команда кадра. Снимок: ответ прежнего вида (asoplay:screenshot или
 *  asoplay:screenshot-error) тем же путём, что события; отказ кадра (code — строка) — его текстом, обрыв связи — без
 *  текста («Скриншот недоступен»). Незнакомое — мимо */
function frameCommand(player, remote, message) {
  if (player._remote !== remote || !message || typeof message !== "object") return;
  if (message.type === "asoplay:capture-screenshot") {
    remote.link.snapshot().then((shot) => feedOld(player, remote, { ...shot, type: "asoplay:screenshot" }),
      (err) => feedOld(player, remote, { type: "asoplay:screenshot-error",
        message: typeof err?.code === "string" ? err.message : "" }));  // у DOMException code — число
    return;
  }
  OLD_COMMANDS.get(message.type)?.(remote.link, message);
}

/** Взять библиотеку заранее: с каждым нашим кадром, пока он грузится */
export function warmRemote() {
  asoPlayer();
}

/** hello кадра библиотеки (протокол AsoPlayer) из окна нашего кадра iframe: связаться с этим документом кадра, если
 *  ещё не связаны. true — сообщение отсюда, дальше его не разбирать */
export function remoteHello(player, iframe, data) {
  if (data?.asoplayer !== 1 || data.type !== "event" || data.name !== "hello") return false;
  const now = player._remote;
  if (now && now.iframe === iframe && now.src === iframe.src) return true;  // этот документ уже связан или вот-вот
  dropRemote(player);
  const remote = { iframe, src: iframe.src, link: null, shim: null, live: false };
  player._remote = remote;
  asoPlayer().then((AsoPlayer) => {
    if (!AsoPlayer || player.destroyed || player._remote !== remote) return;
    remote.link = AsoPlayer.connect(iframe);
    remote.shim = { postMessage: (message) => frameCommand(player, remote, message) };
    [...Object.keys(OLD_EVENTS), "ready", "contextmenu", "panelchange"].forEach((name) => {
      remote.link.on(name, (d) => hearFrame(player, remote, name, d));
    });
  });
  return true;
}

/** Окно нашего кадра для сообщений страницы: заместитель, если кадр библиотеки в этом окне и с этим адресом уже
 *  ответил через порт; иначе окно iframe (прежний кадр, Kodik — и документ, чьё hello пришло, когда в окне был уже
 *  другой); кадра нет — null */
export function frameWindow(player) {
  const iframe = player._iframeEl, remote = player._remote;
  if (!iframe) return null;
  return remote?.live && remote.iframe === iframe && remote.src === iframe.src ? remote.shim : iframe.contentWindow;
}

/** Панель кадра библиотеки, над которой AsoPlayer.skips ставит кнопки ({ right, bottom, height }: px от правого и
 *  нижнего края кадра), или null — прежний кадр, связи ещё нет, панели не видно */
export function framePanel(player) {
  const iframe = player._iframeEl, remote = player._remote;
  return remote?.live && remote.iframe === iframe && remote.src === iframe?.src ? remote.link.panel : null;
}

/** Смена панели кадра библиотеки (ready, panelchange) — в fn(): одна на плеер, её ставит js/player/skip.js */
export function onFramePanel(player, fn) {
  player._onFramePanel = fn;
}

/** Снять связь с кадром: новый адрес или окно кадра, уход со страницы */
export function dropRemote(player) {
  const remote = player._remote;
  player._remote = null;
  remote?.link?.destroy();
}
