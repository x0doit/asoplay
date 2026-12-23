/*
 * Связь плеера со страницей: чат серии, перемотка, «Продолжить с», уборка своего прежнего входа, громкость Kodik
 * клавишами со страницы и кнопки плеера.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import * as account from "../account.js";
import { SheetDrag } from "../shared/sheet-drag.js";
import * as realtime from "../shared/realtime.js";
import { EpisodeChat } from "../chat/episode-chat.js";
import { ResumeButton, resumePoint } from "./resume.js";
import { BACKEND, $, $$ } from "../app/base.js";
import { state, prefs } from "../app/state.js";
import { renderRatingStars } from "../app/anime-extras.js";
import { playerVolume } from "./settings.js";

// Сначала выйти из полного экрана, потом then(); не во весь экран — сразу
const leaveFullscreen = (then) => {
  if (!document.fullscreenElement || !document.exitFullscreen) { then(); return; }
  document.exitFullscreen().then(then, then);
};

export const controlMethods = {
  /** Чат серии (js/chat/episode-chat.js) — на серию num: значок у «Эпизод N», комментарии этой серии, полоски
   *  поверх видео. Чат создаётся один раз, с перемоткой, входом, окнами и подписками на комментарии; с ним —
   *  слушатель полноэкранного режима: кадру уходит, раскрыта ли карточка плеера. Гость нажал «Войти» во весь
   *  экран — сначала выход из полного экрана, потом обычное окно входа (ответ владельца 07.12). Открыли по ссылке
   *  с ?ep= — чат показывается сам, один раз. Ушли со страницы или нет номера — ничего */
  _chatEpisode(num) {
    if (this.destroyed || !num) return;
    if (!this._chat) {
      this._chat = new EpisodeChat({
        malId: this.malId, backend: BACKEND, user: () => state.user, seek: t => this._seekPlayer(t),
        ago: account.ago, site: () => account.socialSiteUrl(),
        gate: () => leaveFullscreen(() => account.openGate("comments")),
        confirm: account.confirmWithCountdown, dialog: account.openDialog,
        watch: objects => realtime.watchComments(objects), sheetDrag: SheetDrag,
      });
      this._chat.setSeek(!!this._seekKind);
      this._onFullscreen = () => {
        const on = !!document.fullscreenElement && document.fullscreenElement === $("#avPlayerCard");
        this._iframeEl?.contentWindow?.postMessage({ type: "asoplay:fullscreen-state", on }, "*");
      };
      document.addEventListener("fullscreenchange", this._onFullscreen);
    }
    this._chat.setEpisode(num);
    if (this._openChatOnce) { this._openChatOnce = false; this._chat.show(); }
  },

  /** Как перематывать в этом кадре: frame — наш кадр (asoplay:seek), kodik — API Kodik, пусто — никак, и минуты в
   *  чате — простой текст. Отметка recover снимается: пока кадр не скажет recover в frame-ready, просьбы
   *  пересоздать кадр и проверить сервер (asoplay:frame-reload, asoplay:frame-check — js/player/frame-reload.js)
   *  не принимаются; начатую просьбу это не отменяет. Не наш кадр — клавиши кадру не уходят. Чату — можно ли
   *  перематывать, «Продолжить» — только для frame и kodik */
  _setSeek(kind) {
    this._seekKind = kind;
    this._frameRecover = false;  // кадр сам скажет recover в frame-ready (js/player/frame-reload.js)
    if (kind !== "frame") this._frameKeys = this._frameVolumeKeys = false;  // клавиши — только кадру, который их ждёт
    this._chat?.setSeek(!!kind);
    this._resume?.setCan(kind === "frame" || kind === "kodik");
  },

  /** Вход закрыт, а видео играет (rerender в boot): своё прежнего входа убрать сразу, не дожидаясь перестройки
   *  страницы, — списки и избранное (событие av:list-updated, state уже гостя), оценку, прогресс в строках серий и
   *  «Продолжить с» */
  clearPersonal() {
    window.dispatchEvent(new CustomEvent("av:list-updated", { detail: { mal_id: this.malId } }));
    renderRatingStars(this.malId);
    this._epProgress = new Map();
    for (const row of $$("#avEpisodesList .ep-row")) this._updateEpisodeRowProgress(Number(row.dataset.num));
    this._resume?.set(null, null);
  },

  /** «Продолжить с m:ss» (js/player/resume.js) для серии idx — у вошедшего, в серии, которую открыли как «где
   *  остановился»: кнопка создаётся один раз, точка — по прогрессу серии; у гостя точки нет */
  _offerResume(idx) {
    const num = Number(this.episodes[idx]?.num);
    this._resume ??= new ResumeButton(at => this._resumePlay(at));
    this._resume.set(num, state.user ? resumePoint(this._epProgress?.get(num)) : null);
  },

  /** Нажали «Продолжить»: перемотка на at и пуск. Наш кадр — asoplay:seek и, если play (по умолчанию да),
   *  asoplay:play; play: false — только перемотка, для пересозданного кадра, где зритель стоял на паузе
   *  (js/player/frame-reload.js). Kodik уже играл — только перемотка, без пуска (_seekPlayer); до своего старта он
   *  перемотку теряет, и она ждёт его пуска: нашего {method:"play"} или ▶ зрителя, если браузер не дал запустить
   *  видео без нажатия; наш пуск (play) взводит часы тишины (js/player/silence.js). Нет кадра или перемотки — ничего */
  _resumePlay(at, { play = true } = {}) {
    const target = this._iframeEl?.contentWindow;
    if (!target) return;
    if (this._seekKind === "frame") {
      target.postMessage({ type: "asoplay:seek", time: at }, "*");
      if (play) target.postMessage({ type: "asoplay:play" }, "*");
    } else if (this._seekKind === "kodik" && this._kodikStarted) {
      this._seekPlayer(at);
    } else if (this._seekKind === "kodik") {
      this._kodikPendingSeek = at;
      if (play) this._silenceWant();
      target.postMessage({ key: "kodik_player_api", value: { method: "play" } }, "*");
    }
  },

  /** Адрес пересоздаваемого кадра: src до #, после # — нынешняя громкость, хранилище кадра и extra (качество и
   *  скорость прежнего кадра), playerVolume.fragment */
  _frameReloadUrl(src, extra) {
    return src.split("#")[0] + playerVolume.fragment(this._frameHost, extra);
  },

  /** Сигналы плеера для «Продолжить» — до отсечки первых секунд: play, duration_update или time_update от Kodik —
   *  его старт, и отложенная перемотка выполняется; time_update — время для кнопки */
  _resumeSignal(d) {
    const key = String(d.key || "");
    if (this._frameIsKodik && /^kodik_player_(play|duration_update|time_update)$/.test(key)) {
      this._kodikStarted = true;
      if (this._kodikPendingSeek != null) {
        const at = this._kodikPendingSeek;
        this._kodikPendingSeek = null;
        this._seekPlayer(at);
      }
    }
    if (key === "kodik_player_time_update" && typeof d.value === "number") this._resume?.time(d.value);
  },

  /** Перемотать плеер на t секунд (целых, не меньше 0): наш кадр — asoplay:seek, иначе — API Kodik (seek). Нет
   *  кадра или перемотки — ничего */
  _seekPlayer(t) {
    const target = this._iframeEl?.contentWindow;
    if (!target || !this._seekKind) return;
    const time = Math.max(0, Math.floor(Number(t) || 0));
    if (this._seekKind === "frame") target.postMessage({ type: "asoplay:seek", time }, "*");
    else target.postMessage({ key: "kodik_player_api", value: { method: "seek", seconds: time } }, "*");
  },

  /** ↑ и ↓ со страницы для Kodik (dir +1 или −1): шаг 10 %, как у его клавиш внутри кадра, через его API, и «без
   *  звука» на нуле; отправное — сохранённая громкость (Kodik сообщает каждую смену), новая тоже сохраняется.
   *  Уровень — наша плашка поверх кадра на 1 с («Громкость N %» или «Звук выключен»): его собственная снаружи не
   *  вызывается. Нет кадра — ничего */
  _kodikVolumeStep(dir) {
    const target = this._iframeEl?.contentWindow;
    if (!target) return;
    const saved = playerVolume.load() || { volume: 1, muted: false };
    const heard = saved.muted ? 0 : saved.volume;
    const next = Math.min(1, Math.max(0, Math.round((heard + dir * 0.1) * 100) / 100));
    target.postMessage({ key: "kodik_player_api", value: { method: "volume", volume: next } }, "*");
    target.postMessage({ key: "kodik_player_api", value: { method: next > 0 ? "unmute" : "mute" } }, "*");
    playerVolume.save({ volume: next, muted: next <= 0 });
    const box = $(".sp-video");
    if (!box) return;
    let plate = box.querySelector(".sp-volume-level");
    if (!plate) {
      plate = document.createElement("div");
      plate.className = "sp-volume-level";
      plate.setAttribute("role", "status");
      box.append(plate);
    }
    plate.textContent = next > 0 ? `Громкость ${Math.round(next * 100)} %` : "Звук выключен";
    plate.hidden = false;
    clearTimeout(this._volumeLevelTimer);
    this._volumeLevelTimer = setTimeout(() => { plate.hidden = true; }, 1000);
  },

  /** Кнопки плеера, каждая — один раз: «Озвучка» открывает и закрывает окно озвучек; закрывают его и клик мимо
   *  окна и кнопки, клик по затемнению (.sp-dub-scrim с data-dub-close, на телефоне — фон под листом) и Esc.
   *  «Предыдущая» и «Следующая» — соседние серии; «Автопереключение серий» — как в настройках, его смена сохраняется */
  _bindPlayerControls() {
    const trigger = $("#avDubTrigger");
    const pop = $("#avDubPop");
    if (trigger && !trigger._bound) {
      trigger._bound = true;
      trigger.addEventListener("click", e => {
        e.stopPropagation();
        this.toggleDubPop();
      });
      document.addEventListener("click", e => {
        if (pop?.hidden) return;
        if (e.target.closest?.("[data-dub-close]") || (!pop.contains(e.target) && !trigger.contains(e.target))) this.closeDubPop();
      });
      document.addEventListener("keydown", e => {
        if (e.key === "Escape" && pop && !pop.hidden) this.closeDubPop();
      });
    }
    const prev = $("#avPrevEp");
    const next = $("#avNextEp");
    if (prev && !prev._bound) {
      prev._bound = true;
      prev.addEventListener("click", () => { if (this.currentEp > 0) this.playEpisode(this.currentEp - 1); });
    }
    if (next && !next._bound) {
      next._bound = true;
      next.addEventListener("click", () => { if (this.currentEp < this.episodes.length - 1) this.playEpisode(this.currentEp + 1); });
    }
    const cb = $("#avAutoNext");
    if (cb && !cb._bound) {
      cb._bound = true;
      cb.checked = state.autoNext;
      cb.addEventListener("change", () => prefs.setAutoNext(cb.checked));
    }
  },
};
