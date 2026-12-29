/*
 * Сигналы плеера и автопереход: слушатель сообщений кадра (только от нашего кадра) и клавиш, «играет», пауза для
 * «смотрит», автопереход и сторож досмотра.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { armNextPlay } from "./next-play.js";
import { libraryKeys } from "./library.js";
import { remoteHello, strayFrameMessage } from "./remote.js";
import { syncSkips } from "./skip.js";
import * as realtime from "../shared/realtime.js";
import { screenElement } from "../shared/screen.js";
import { $ } from "../app/base.js";
import { state } from "../app/state.js";

// Пауза или конец серии дольше этого — друзья больше не видят «смотрит»; короче — мигало бы на двойном щелчке
const WATCH_PAUSE_MS = 10_000;

export const autoNextMethods = {
  /** Слушатели плеера, один раз на плеер. Сообщения кадров (yummyani, Kodik, Aksor и наш) принимаются только от
   *  кадра — от его окна или его источника, а без кадра никакие: иначе чужая страница могла бы включить
   *  автопереход и подделать прогресс. По порядку: пересоздание кадра, меню, снимок, громкость, сообщения нашего
   *  кадра; остальное — сигналы «Продолжить», «играет» и сторожа тишины Kodik (js/player/silence.js), отметка, что
   *  плеер озвучки подаёт сигналы. Первые 5 с после пуска серии дальше не считаются, кроме длины серии от Kodik: она
   *  одна и часто раньше. Время — позиция, чат и точка прогресса; перемотка Kodik — позиция и кнопки поверх видео (на
   *  паузе он шлёт только её); длительность — если больше 30 с; play — был сигнал плеера; конец серии (по ключу или по
   *  состоянию) — отметка досмотра и, если она удалась, автопереход; позиция за 3 с до конца — отметка досмотра.
   *  Клавиши со страницы (AsoPlayer.keys, js/player/library.js): ← → и пробел — нашему кадру, если он их берёт; ↑ и
   *  ↓ — ему же или громкостью Kodik через его API, по правилу как у YouTube: играет, во весь экран или последним
   *  нажимали по блоку плеера (сам плеер, его кнопки, выбор серии); другие плееры клавиш не получают */
  _setupAutoNext() {
    if (this._msgBound) return;
    this._msgBound = true;
    this._lastTime = 0;
    this._duration = 0;
    this._autoFired = false;
    this._playStartedAt = 0;
    this._sawPlaybackSignal = false;
    this._playheadMin = 0;
    this._onMessage = (e) => {
      if (this.destroyed) return;
      const iframe = this._iframeEl;
      if (!iframe) return;  // без кадра законных сообщений нет
      // Окно кадра или заместитель кадра библиотеки (js/player/remote.js): его события приходят сюда же
      const fromDirectFrame = e.source === iframe.contentWindow || e.source === this._frameWindow();
      let fromFrameOrigin = false;
      try {
        fromFrameOrigin = !!e.origin && new URL(iframe.src).origin === e.origin;
      } catch (_) {}
      if (!fromDirectFrame && !fromFrameOrigin) return;
      const d = e.data;
      if (e.source === iframe.contentWindow && remoteHello(this, iframe, d)) return;  // кадр библиотеки
      if (strayFrameMessage(this, e)) return;  // «кадр готов» и просьбы пересоздать — только через связь
      if (d && typeof d === "object" && this._frameReload.message(d, e)) return;
      if (d && typeof d === "object" && this._handlePlayerContextMenuMessage(d)) return;
      if (d && typeof d === "object" && this._handlePlayerScreenshotMessage(d)) return;
      if (d && typeof d === "object" && this._handlePlayerVolumeMessage(d)) return;
      if (d && typeof d === "object" && this._handleFrameErrorMessage(d)) return;
      if (d && typeof d === "object" && this._handleChatFrameMessage(d)) return;
      if (d && typeof d === "object") { this._resumeSignal(d); this._trackPlaying(d); this._silenceSignal(d); }
      this._dubSawEvent = true;
      const since = Date.now() - (this._playStartedAt || 0);
      if (since < 5000 && !(this._frameIsKodik && d?.key === "kodik_player_duration_update")) return;
      let key = "", val = null;
      if (typeof d === "string") {
        try { const p = JSON.parse(d); key = p.key || p.event || p.type || ""; val = p.value ?? p.time ?? p.data; }
        catch { key = d; }
      } else if (d && typeof d === "object") {
        key = d.key || d.event || d.type || "";
        val = d.value ?? d.time ?? d.data;
      }
      if (!key) return;
      const k = String(key).toLowerCase();
      const vObj = val && typeof val === "object" ? val : null;
      const n = typeof val === "number" ? val
              : (vObj && typeof vObj.current_time === "number") ? vObj.current_time
              : (vObj && typeof vObj.time === "number") ? vObj.time
              : null;
      const vState = (vObj && (vObj.state || vObj.status)) ? String(vObj.state || vObj.status).toLowerCase() : "";
      if (vObj && typeof vObj.duration === "number" && vObj.duration > 30) this._duration = vObj.duration;
      if (k.includes("time_update") || k === "timeupdate") {
        if (n != null) {
          this._lastTime = n;
          this._chat?.time(n, this._duration);
          if (n > 0) this._sawPlaybackSignal = true;
          if (n > 0 && (!this._playheadMin || n < this._playheadMin)) this._playheadMin = n;
          const epNum = this.episodes[this.currentEp]?.num;
          const secs = Math.floor(n);
          const dur = Math.floor(this._duration || 0);
          this._recordProgressPoint(epNum, secs, dur);
        }
      }
      else if (k === "kodik_player_seek") {  // на паузе Kodik шлёт после перемотки только её, time_update — с пуском
        if (n != null && n >= 0) { this._lastTime = n; syncSkips(this); }  // точки прогресса нет: она — по показу
      }
      else if (k.includes("duration")) { if (n != null && n > 30) this._duration = n; }
      else if (k === "play" || k === "playing" || k.includes("player_play")) {
        this._sawPlaybackSignal = true;
      }
      else if (k === "end" || k === "ended" || k === "finish" || k === "finished" || k === "complete" || k.includes("video_end") || k.includes("playback_finished")) {
        if (this._recordCurrentEpisodeComplete({ allowEndedSignal: true })) this._maybeAutoNext("ended");
      }
      if (vState === "end" || vState === "ended" || vState === "finished" || vState === "complete") {
        if (this._recordCurrentEpisodeComplete({ allowEndedSignal: true })) this._maybeAutoNext("ended");
      }
      if (this._duration > 30 && this._lastTime >= this._duration - 3) {
        this._recordCurrentEpisodeComplete();
      }
    };
    window.addEventListener("message", this._onMessage);
    // Клавиши с фокусом на странице — AsoPlayer.keys библиотеки (js/player/library.js): ← →, пробел, F и M — нашему
    // кадру (asoplay:key); ↑ и ↓ — ему же, если он их берёт, или громкостью Kodik через его API, по правилу как у
    // YouTube: играет, во весь экран или последним нажимали по блоку плеера (сам плеер, его кнопки, выбор серии);
    // другие плееры клавиш не получают
    this._unbindKeys = libraryKeys(this, {
      target: () => {
        const win = this._frameWindow();
        if (!win) return null;
        if (this._frameKeys && this._seekKind === "frame") {
          return { press: (key) => win.postMessage({ type: "asoplay:key", key }, "*"),
            can: { volumeKeys: this._frameVolumeKeys } };
        }
        return this._frameIsKodik ? { volumeStep: (dir) => this._kodikVolumeStep(dir) } : null;
      },
      playing: () => this._playing,
      fullscreen: () => !!screenElement() && [$("#avPlayerCard"), this._iframeEl].includes(screenElement()),
      box: "#avPlayerCard, .ep-panel",
    });
  },

  /** Играет ли видео — по сигналам play, pause и конца серии от нашего кадра и Kodik (ключи kodik_player_*): нужно
   *  правилу ↑ и ↓ со страницы, полоскам чата (видео стоит — их нет) и «смотрит» друзьям: пауза и конец серии гасят
   *  его через 10 с (_armWatchPause), пуск возвращает сразу; пошло видео — адрес кадра снова принимает сообщение об
   *  ошибке (fallback.js) */
  _trackPlaying(d) {
    const key = String(d.key || "");
    if (key === "kodik_player_play" || key === "kodik_player_video_started") {
      this._playing = true;
      this._fallbackSrc = "";  // кадр сыграл — с его адреса снова примем сообщение об ошибке (js/player/fallback.js)
      if (this._dropWatchPause()) realtime.refreshWatching();  // «смотрит» сразу, а не на сверке раз в 15 с
    }
    else if (key === "kodik_player_pause" || key === "kodik_player_video_ended") {
      this._playing = false;
      this._armWatchPause();
    }
    else return;
    this._chat?.setPlaying(this._playing);
  },

  /** Пауза или конец серии: через 10 с отметка _watchPaused — по ней presenceWatching (js/app.js) отдаёт null — и
   *  сразу сообщить серверу (realtime.refreshWatching). Таймер уже идёт или отметка стоит — ничего: повтор паузы срок
   *  не продлевает. Правило полутора минут без сигнала плеера (_lastPlaybackAt) отметка не трогает */
  _armWatchPause() {
    if (this._watchPauseTimer || this._watchPaused) return;
    this._watchPauseTimer = setTimeout(() => {
      this._watchPauseTimer = 0;
      this._watchPaused = true;
      realtime.refreshWatching();
    }, WATCH_PAUSE_MS);
  },

  /** Снять таймер и отметку паузы — на пуске, новом кадре (js/player/frame.js) и уходе со страницы (destroy): после
   *  них запоздалый «не смотрит» не уйдёт. Ответ — стояла ли отметка, то есть «смотрит» уже погашено */
  _dropWatchPause() {
    if (this._watchPauseTimer) clearTimeout(this._watchPauseTimer);
    this._watchPauseTimer = 0;
    const was = !!this._watchPaused;
    this._watchPaused = false;
    return was;
  },

  /** Автопереход на следующую серию по концу серии (kind ended, иначе ничего): один раз за серию, с включённым
   *  автопереходом и не с последней серии. Не идёт, если позиция известна и до конца больше секунды (некоторые
   *  плееры шлют «complete» раньше). Позиция дошла до конца с более раннего места этой серии — настоящий конец;
   *  голый сигнал конца ждёт минуту и половину серии от пуска */
  _maybeAutoNext(kind) {
    if (kind !== "ended") return;
    if (this._autoFired || this.destroyed) return;
    if (!state.autoNext) return;
    if (this.currentEp >= this.episodes.length - 1) return;
    // Some embedded players emit broad "complete" messages before the actual
    // media end. If we still know the playhead is behind the duration, do not
    // skip the final seconds.
    if (this._duration > 30 && this._lastTime > 0 && this._lastTime < this._duration - 1) return;
    // A playhead that reached the end from earlier in this episode is a real
    // end: watched through, started mid-episode, rewound or seeked there. Only
    // a bare end signal waits for the clock: a minute and half the episode.
    const played = this._duration > 30 && this._lastTime - this._playheadMin >= 3;
    const elapsedMs = Date.now() - (this._playStartedAt || 0);
    if (!played && (elapsedMs < 60_000 || (this._duration > 30 && elapsedMs < this._duration * 500))) return;
    this._autoFired = true;
    armNextPlay(this, this.playEpisode(this.currentEp + 1));  // пуск новой серии (js/player/next-play.js)
  },

  /** Сторож досмотра раз в 2 с: с включённым автопереходом и не на последней серии позиция за 3 с до конца
   *  отмечает серию досмотренной. Только по времени плеера, не по времени на странице; прежний сторож снимается,
   *  после автоперехода или ухода со страницы — останавливается */
  _armFallback() {
    if (this._fallbackInt) { clearInterval(this._fallbackInt); this._fallbackInt = null; }
    this._fallbackInt = setInterval(() => {
      if (this.destroyed || this._autoFired) { clearInterval(this._fallbackInt); return; }
      const d = this._duration, t = this._lastTime;
      // Watchdog only mirrors real player time. Never estimate watch progress
      // from wall-clock time spent on the page.
      if (!state.autoNext) return;
      if (this.currentEp >= this.episodes.length - 1) return;
      if (d > 30 && t >= d - 3) {
        this._recordCurrentEpisodeComplete();
      }
    }, 2000);
  },
};
