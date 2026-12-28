/*
 * Кадр плеера, часть 4: показ после сбоя возвращается сам. Сеть (MediaError 2) или зависание — зритель хочет показ (не
 * пауза и не конец), а позиция 15 с не идёт и данные не приходят, или перемотка столько же не кончается; до первого
 * показа после загрузки, до первых данных после перемотки и для первой попытки — 45 с, бюджет прокси, а у кадра, что
 * уже показывал видео, первой попытке — 20 с. Тогда тот же источник заново с позиции через 1, 3 и 6 с с плашкой
 * «Восстанавливаем видео…», с первой попытки — странице проверить сервер (часть 5): ошибкам до трёх попыток, тихому
 * зависанию одна, а кадр, ещё не показавший видео, сразу просит страницу. Разбор (3) — одна попытка;
 * источник не годится (4) или попытки кончились — просьба странице. Ошибка 1 — наши же смены источника; без сети
 * попытки не тратятся — ждём online. Позиция — последняя секунда показа или точка перемотки, и во время восстановления
 * (часть 2, seekVideo); пошло само, пока ждём попытку или страницу, — их нет. Пауза зрителя остаётся паузой, пауза
 * браузера после сбоя — нет. Пока показ не вернулся, время странице не идёт; звук, скорость и качество остаются.
 * Источник ставит setSource (04-hls.js): свой плеер браузера или hls.js, сбои hls.js приходят сюда же. Поток напрямую
 * с CDN до первого показа вместо попытки уходит на запасной путь (04-direct.js).
 *
 * Автор: Чепела Даниэль Максимович.
 */
  const recoverPlate = document.getElementById("av-recover");
  const RETRY_DELAYS = [1000, 3000, 6000];
  const STALL_MS = 15000;
  const START_MS = 45000;  // до первого показа: соединение прокси 2 × 6 с и чтение до 30 с
  const SHOWN_RETRY_MS = 20000;  // попытке 1 у кадра, что показывал: источник только что отдавал — 2 × 6 с и 8 с
  const HEALTHY_MS = 60000;
  let attempts = 0, decodeRetried = false, pending = null, started = false, shown = false;
  let progressAt = performance.now(), restoreStarted = 0, healthySince = 0, retryTimer = 0, rate = video.playbackRate;
  let waitingOnline = false, waitingServer = false, reloadAsked = false, refused = false;
  const plate = (text) => { recoverPlate.textContent = text; recoverPlate.hidden = !text; };
  // Зависшее видео пошло само, пока ждём попытку (сеть вернулась, зритель перемотал): попытка не нужна
  const healed = () => {
    restoring = false;
    plate("");
    settled();
    syncToggle();
    sendTime();
  };
  // Позиция и движение показа. Пока источник грузится заново (pending), время идёт от нуля — не в счёт; счётчик
  // попыток — сначала после минуты показа
  video.addEventListener("timeupdate", () => {
    if (pending || !Number.isFinite(video.currentTime)) return;
    const now = performance.now(), moved = video.currentTime !== lastTime;
    if (moved) progressAt = now;
    lastTime = video.currentTime;
    if (restoring && moved && !video.paused) healed();
    if (restoring) return;
    if (moved) started = shown = true;  // видео пошло после перемотки — снова 15 с
    if (!healthySince) healthySince = now;
    if (attempts && now - healthySince >= HEALTHY_MS) {
      attempts = 0;
      decodeRetried = false;
    }
  });
  // Перемотка — тоже позиция (во время восстановления её пишет и seekVideo, часть 2): туда и вернёмся. Часы зависания
  // — с её начала, и до первых данных после неё предел — бюджет прокси, как на старте
  video.addEventListener("seeking", () => {
    if (!Number.isFinite(video.currentTime)) return;
    lastTime = video.currentTime;
    progressAt = performance.now();
    started = false;
  });
  video.addEventListener("play", () => { wantPlay = true; });
  // Пауза браузера после сбоя (у Chrome — сразу за error) и при загрузке не в счёт; паузу зрителя ставит togglePlay
  video.addEventListener("pause", () => { if (!restoring && !video.error) wantPlay = false; });  // и конец серии
  video.addEventListener("playing", () => { started = shown = true; });
  video.addEventListener("ratechange", () => { if (!restoring) rate = video.playbackRate; });
  video.addEventListener("durationchange", () => {
    if (Number.isFinite(video.duration) && video.duration > 0) knownLength = video.duration;
  });
  // Данные приходят — не зависание, даже если позиция стоит: медленный первый байт, медленная сеть. У hls.js — куски
  // потока (04-hls.js): progress при MSE браузеры шлют не все
  const dataCame = () => {
    progressAt = performance.now();
    if (restoring) restoreStarted = progressAt;
  };
  video.addEventListener("progress", dataCame);
  // Тот же источник заново; позицию и желание зрителя берём, когда метаданные пришли: он мог перемотать или
  // поставить паузу. Скорость — как была (load() её сбрасывает), качество — текущее
  const reloadSource = () => {
    const item = sources[currentQuality] || sources[0];
    if (!item || !item.url) return askPage("no-source");
    if (pending) {
      video.removeEventListener("loadedmetadata", pending.loaded);
      video.removeEventListener("seeked", pending.restored);
    }
    restoring = true;
    started = false;
    restoreStarted = performance.now();
    healthySince = 0;
    const restored = () => {
      video.removeEventListener("seeked", restored);
      pending = null;
      restoring = false;
      progressAt = performance.now();
      plate("");
      settled();
      if (wantPlay) tryPlay();
      else showStart();
      syncToggle();  // ▶, которую браузер не пустил, — значок паузы
      sendTime();
    };
    const loaded = () => {
      video.removeEventListener("loadedmetadata", loaded);
      video.playbackRate = rate;
      if (lastTime > 0) {
        video.addEventListener("seeked", restored);
        try { video.currentTime = lastTime; } catch (_) { restored(); }
      } else {
        restored();
      }
    };
    pending = { loaded, restored };
    video.addEventListener("loadedmetadata", loaded);
    setSource(item.url);
  };
  // Смена качества зрителем (часть 2): с позиции и без нуля странице; во время восстановления и после отказа — заново
  // сейчас (часть 5)
  const reloadQuality = () => {
    if (restoring) return restoreNow();
    if (Number.isFinite(video.currentTime) && video.currentTime > 0) lastTime = video.currentTime;
    reloadSource();
  };
  // Без сети попытки не тратим и странице не пишем: плашка «Нет сети», с online — заново
  const offline = () => {
    if (navigator.onLine !== false) return false;
    if (!waitingOnline) {
      waitingOnline = true;
      restoring = true;
      plate("Нет сети");
      window.addEventListener("online", () => {
        waitingOnline = false;
        plate("Восстанавливаем видео…");
        reloadSource();
      }, { once: true });
    }
    return true;
  };
  // Попытка. Тихо (silent: ни данных, ни ошибки) та же ссылка ещё раз не поможет: после попытки 1 — странице за
  // свежими, а кадр, ещё не показавший видео, просит её сразу; ошибки показа приходят сразу — им три
  const retry = (silent) => {
    clearTimeout(retryTimer);
    if (reloadAsked || refused || waitingServer || offline()) return;
    if (!shown && toProxy("retries")) return;
    if (attempts >= RETRY_DELAYS.length || (silent && (attempts > 0 || !shown))) {
      return askPage("retries");
    }
    askCheck();
    restoring = true;
    restoreStarted = performance.now();
    plate("Восстанавливаем видео…");
    syncToggle();
    retryTimer = setTimeout(reloadSource, RETRY_DELAYS[attempts++]);
  };
  // Ошибка показа (из части 2): true — её взяли здесь. MediaError: 1 — прервали мы сами (смена источника), 2 — сеть,
  // 3 — разбор, 4 — источник не годится
  const recoverFromError = () => {
    const code = video.error ? video.error.code : 0;
    if (code === 1) return true;
    if (!Array.isArray(sources) || !sources.length) return false;
    if (code === 4 || (code === 3 && decodeRetried)) {
      askPage(code === 4 ? "source" : "decode");
      return true;
    }
    if (code === 3) decodeRetried = true;
    retry();
    return true;
  };
  // Зависание меряем отметками времени: в фоновой вкладке таймеры прореживаются, а отметки — нет. Попытка, которая сама
  // не вернула показ за то же время, — тоже тихое зависание (retry молчит, пока ждём страницу, сеть или после отказа)
  setInterval(() => {
    // 45 с — показу после загрузки и перемотки до первых данных и первой попытке кадра, что видео ещё не показывал;
    // 20 с — первой попытке после показа; дальше 15 с: сервер жив, видео стоит
    const now = performance.now();
    const limit = started || (restoring && attempts > 1) ? STALL_MS
      : restoring && attempts === 1 && shown ? SHOWN_RETRY_MS : START_MS;
    if (restoring) {
      if (now - restoreStarted >= limit) retry(true);
      return;
    }
    if (!wantPlay || video.paused) {  // пауза — и конец серии, и ▶, которую браузер не пустил
      progressAt = now;
      return;
    }
    if (now - progressAt >= limit) retry(true);
  }, 2000);
