/*
 * Пуск серии: озвучки из кэша или загрузкой, другой источник для серии, свой плеер любимой озвучки, выбор озвучки и
 * её пуск.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { $, $$, esc } from "../app/base.js";

export const playbackMethods = {
  /** Включить серию i. Ушли со страницы — ничего. Новый запрос (reqId): окно «непросмотренной» закрывается, счёт
   *  автоперехода и досмотра — с нуля, сторож досмотра (_armFallback), отметка текущей в списке; серии i нет —
   *  дальше ничего. Серия запоминается во вкладке; строка серии над плеером, «Продолжить» и чат — на неё;
   *  «Предыдущая» и «Следующая» выключены на краях; «Загружаем озвучки для N-й серии…». Озвучки — из кэша, иначе
   *  загрузка (с повтором при просроченном ключе); пусто — «Ищем у другого источника…» и другой источник для этой
   *  серии (_tryAlternativeSourceForEpisode); всё ещё пусто — сбой загрузки исключением, иначе «Озвучки не найдены»
   *  без спиннера: больше ничего не грузится.
   *  Адреса кадров — заранее (_prefetchDubUrls). Активен свой плеер любимой озвучки, а кадра не дала ни одна
   *  озвучка (все ответили; у AniLibria и SameBand сейчас только потоки m3u8) — та же серия у обычных источников,
   *  любимая — там, и нашедшийся источник становится активным, дальше серии идут с него; не нашёлся — для
   *  следующих серий шаг не повторяется (после выбора озвучки _favoriteSource пуст); таймаут или устаревший ключ —
   *  не ответ, и запасной упал — остаёмся на своём. Затем выбор озвучки (_pickDubIndex), окно озвучек и пуск
   *  (playDub; opts.reload === true — «Повторить»: кадр новым окном и при том же адресе). Устаревший запрос — выход
   *  на каждом шаге; сбой — «Не удалось загрузить озвучки. Попробуйте ещё раз.» с повтором (он — с reload) */
  async playEpisode(i, opts) {
    if (this.destroyed) return;
    const reload = opts?.reload === true;
    this.closeEpisodeUnwatchConfirm();
    const reqId = ++this._reqId;
    this.currentEp = i;
    this._autoFired = false;
    this._lastTime = 0;
    this._duration = 0;
    this._playStartedAt = Date.now();
    this._sawPlaybackSignal = false;
    this._playheadMin = 0;
    this._lastCompleteSignalEp = null;
    this._armFallback();
    $$("#avEpisodesList .ep-row").forEach((b, idx) => b.classList.toggle("active", idx === i));
    // aviev_watch_history теперь создаётся ТОЛЬКО серверным progress-event'ом,
    // когда просмотр перевалил за 5 минут. Не стартуем фейковые записи «просто
    // открыл страницу» — фид «Продолжить просмотр» должен быть честный.
    let ep = this.episodes[i];
    if (!ep) return;
    this._rememberTabEpisode(ep.num);
    $("#avEpInfo").innerHTML = `<span class="sp-ep-num">${ep.num}</span><span class="sp-ep-title">${esc(ep.name)}</span>`;
    this._resume?.episode(Number(ep.num));
    this._chatEpisode(ep.num);
    this._syncEpisodeNav();
    this.status(`Загружаем озвучки для ${ep.num}-й серии…`);

    try {
      let dubs = this._dubsCache.get(ep.num);
      if (!dubs) {
        let loadError = null;
        try {
          dubs = await this._loadEpisodeDubs(ep, reqId, { retryStale: true });
        } catch (err) {
          loadError = err;
          console.warn("episode dubs failed", err);
          dubs = [];
        }
        if (reqId !== this._reqId) return;
        if (!dubs.length) {
          this.status("Ищем у другого источника…");
          const fallback = await this._tryAlternativeSourceForEpisode(ep.num, reqId);
          if (reqId !== this._reqId) return;
          if (fallback) {
            ep = fallback.ep;
            dubs = fallback.dubs;
          }
        }
        if (!dubs.length) {
          if (loadError) throw loadError;
          this.status("Озвучки не найдены", { done: true });
          return;
        }
        this._dubsCache.set(ep.num, dubs);
      }
      this.currentDubs = dubs;
      await this._prefetchDubUrls(dubs, reqId);
      if (reqId !== this._reqId) return;
      // Свой плеер любимой озвучки идёт первым, только если дал кадр, который страница играет. Каждая озвучка ответила
      // списком видео, и кадра нет ни в одном (у AniLibria и SameBand сейчас только потоки m3u8) — та же серия у
      // обычных источников, любимая — там. Таймаут или устаревший ключ — не ответ: остаёмся на своём, кадр дождётся
      // playDub. Запасной упал — тоже остаёмся на своих озвучках
      if (this._activeSource && this._activeSource === this._favoriteSource()
          && dubs.every(d => d._videosAnswered && !d.iframeUrl)) {
        let fallback = null;
        try {
          fallback = await this._tryAlternativeSourceForEpisode(ep.num, reqId);
        } catch (err) {
          console.warn("own player gave no frame, and the other sources failed", err);
        }
        if (reqId !== this._reqId) return;
        if (fallback) {
          ep = fallback.ep;
          dubs = fallback.dubs;
          this.currentDubs = dubs;
          await this._prefetchDubUrls(dubs, reqId);
          if (reqId !== this._reqId) return;
        }
      }

      const idx = this._pickDubIndex(dubs);
      this.currentDubIdx = idx;
      this.renderDubs();
      await this.playDub(idx, { reload });
    } catch (e) {
      if (reqId !== this._reqId || this.destroyed) return;
      console.warn("episode playback load failed", e);
      this.currentDubs = [];
      this.renderDubs();
      this.status("Не удалось загрузить озвучки. Попробуйте ещё раз.", {
        retry: () => this.playEpisode(this.currentEp, { reload: true }),
      });
    }
  },
};
