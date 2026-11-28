/*
 * Кадр плеера, часть 5: просьба странице и её ответ. Источник не годится или попытки кончились (часть 4) — странице
 * asoplay:frame-reload с позицией, игрой (play — хотел ли зритель показ), качеством и скоростью: она пересоздаст кадр
 * со свежими ссылками (js/player/frame-reload.js), а новый кадр возьмёт качество и скорость из #asoplay. Отказ
 * страницы (asoplay:frame-reload-no) или её молчание 10 с — «Видео не загрузилось» на плашке и «Продолжить»; ▶ в
 * панели, пробел и клик по видео — тоже «Продолжить». Время странице так и не идёт. В конце — сигнал странице и первый
 * показ (закрывает обёртку кадра из части 1).
 *
 * Автор: Чепела Даниил Максимович.
 */
  let answerTimer = 0;
  // Страница отказала или молчит: «Видео не загрузилось» — на плашке сверху, кнопку она не заслоняет
  const giveUp = () => {
    refused = true;
    wantPlay = false;
    plate("Видео не загрузилось");
    start.setAttribute("aria-label", "Продолжить");
    start.classList.remove("hidden");
    syncToggle();
  };
  // Заново сейчас, с позиции: «Продолжить» после отказа и смена качества, пока показ не вернулся
  const restoreNow = () => {
    clearTimeout(retryTimer);
    clearTimeout(answerTimer);
    refused = reloadAsked = false;
    start.setAttribute("aria-label", "Смотреть");
    hideStart();
    plate("Восстанавливаем видео…");
    reloadSource();
  };
  // ▶, пробел, клик по видео и «Продолжить» после отказа (tryPlay, часть 2): заново, попытки — сначала
  const playAfterRefusal = () => {
    if (!refused) return false;
    attempts = 0;
    decodeRetried = false;
    wantPlay = true;
    restoreNow();
    syncToggle();
    return true;
  };
  // Ссылки источника, видимо, не живы — странице: пересоздать кадр со свежими и продолжить с позиции. Страница со
  // старым кодом не ответит — через 10 с сдаёмся сами
  const askPage = (why) => {
    if (reloadAsked || offline()) return;
    reloadAsked = true;
    restoring = true;
    plate("Восстанавливаем видео…");
    const label = sources[currentQuality] && sources[currentQuality].label;
    try {
      parent.postMessage({ type: "asoplay:frame-reload", time: lastTime, why, play: wantPlay,
        quality: typeof label === "string" ? label : "", rate }, "*");
    } catch (_) {}
    clearTimeout(answerTimer);
    answerTimer = setTimeout(() => { if (reloadAsked && !refused) giveUp(); }, 10000);
  };
  window.addEventListener("message", (event) => {
    const data = event.data;
    const fromPage = event.source === window.parent && Array.isArray(pageOrigins) && pageOrigins.includes(event.origin);
    if (!fromPage || !data) return;
    if (data.type === "asoplay:frame-reload-no") giveUp();
  });
  // Пересозданный кадр: качество — по подписи, скорость — как была (страница передала их в #asoplay)
  const handed = handoff && typeof handoff.quality === "string"
    ? sources.findIndex((item) => item && item.label === handoff.quality) : -1;
  if (handed > 0) {
    currentQuality = handed;
    video.src = sources[handed].url;
    renderQuality();
  }
  if (handoff && Number.isFinite(handoff.rate) && handoff.rate >= 0.25 && handoff.rate <= 4) {
    rate = video.defaultPlaybackRate = video.playbackRate = handoff.rate;
  }
  // Странице: этот плеер умеет перематывать — минуты в чате серии становятся кнопками, — принимает клавиши, ↑ и ↓ тоже,
  // и возвращает показ после сбоя сам (recover: при нужде просит asoplay:frame-reload)
  try {
    parent.postMessage({ type: "asoplay:frame-ready", seek: true, keys: true, volumeKeys: true, recover: true }, "*");
  } catch (_) {}
  try { video.load(); } catch (_) {}
  syncToggle();
  syncProgress();
  setTimeout(() => { if (video.paused) showStart(); }, 500);
})();
