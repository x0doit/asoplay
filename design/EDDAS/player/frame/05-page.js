/*
 * Кадр плеера, часть 5: страница. Источник не годится или попытки кончились (часть 4) — у потока напрямую сначала
 * запасной путь (04-direct.js), иначе странице asoplay:frame-reload с позицией, игрой (play — хотел ли зритель
 * показ), качеством и скоростью: она пересоздаст кадр со свежими ссылками
 * (js/player/frame-reload.js), новый кадр возьмёт качество и скорость из #asoplay. Пока просьба ждёт, новое желание
 * зрителя уходит следом (frame-reload-wish); показ вернулся сам — просьба снимается (frame-reload-cancel), и поздний
 * отказ или молчание уже не в счёт. Отказ (frame-reload-no) или молчание 10 с — «Видео не загрузилось» на плашке и
 * «Продолжить», а странице — asoplay:frame-error (load_failed; played — было ли видео до сбоя); ▶ в панели, пробел и
 * клик по видео — тоже «Продолжить». С первой попыткой — странице проверить сервер
 * (frame-check со сроком): не жив (frame-down; так же страница отвечает и вместо пересоздания) — «Нет связи с сервером»
 * без попыток, ▶ — проверить сразу, жив (frame-up) — заново; страница проверяет 30 с, кадр ждёт её ещё 10 с — и отказ.
 * Время странице не идёт, пока показ не вернулся. Видна ли панель кадра — странице (asoplay:controls): значок чата во
 * весь экран гаснет вместе с ней. В конце — сигнал странице и первый показ (закрывает обёртку кадра); ▶ нажали раньше,
 * чем пришёл этот скрипт (клик поймал frame.html), — показ сам, после load().
 *
 * Автор: Чепела Даниэль Максимович.
 */
  const SERVER_WAIT_MS = 30000;  // столько страница проверяет сервер; кадр ждёт её ещё SERVER_GRACE_MS
  const SERVER_GRACE_MS = 10000;
  let answerTimer = 0, serverTimer = 0, checked = false;
  const post = (message) => {
    try { parent.postMessage(message, "*"); } catch (_) {}
  };
  // Страница отказала или молчит: «Видео не загрузилось» — на плашке сверху, кнопку она не заслоняет
  const giveUp = () => {
    refused = true;
    waitingServer = wantPlay = false;
    plate("Видео не загрузилось");
    post({ type: "asoplay:frame-error", reason: "load_failed", played: lastTime > 0 });
    start.setAttribute("aria-label", "Продолжить");
    start.classList.remove("hidden");
    syncToggle();
  };
  // Показ вернулся (часть 4) или пойдёт заново: просьба странице снимается, отказ, ожидание сервера и попытка — тоже
  const settled = () => {
    if (reloadAsked) post({ type: "asoplay:frame-reload-cancel" });
    [retryTimer, answerTimer, serverTimer].forEach(clearTimeout);
    reloadAsked = refused = waitingServer = checked = false;
    start.setAttribute("aria-label", "Смотреть");
  };
  // Заново сейчас, с позиции: «Продолжить» после отказа, сервер снова отвечает, качество во время восстановления
  const restoreNow = () => {
    settled();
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
    if (reloadAsked || waitingServer || offline() || toProxy(why)) return;
    reloadAsked = restoring = true;
    plate("Восстанавливаем видео…");
    const label = sources[currentQuality] && sources[currentQuality].label;
    post({ type: "asoplay:frame-reload", time: lastTime, why, play: wantPlay,
      quality: typeof label === "string" ? label : "", rate });
    clearTimeout(answerTimer);
    answerTimer = setTimeout(giveUp, 10000);  // показ вернулся — таймер снят (settled)
  };
  // Новое желание зрителя (▶ или пауза, часть 2), пока показ не вернулся. Ждём страницу — ей следом: новый кадр придёт
  // с ним; ждём сервер, а это ▶ — проверить его сразу, не дожидаясь очередной проверки
  const wished = () => {
    if (reloadAsked) post({ type: "asoplay:frame-reload-wish", play: wantPlay });
    else if (waitingServer && wantPlay) post({ type: "asoplay:frame-check", wait: SERVER_WAIT_MS });
  };
  // С первой попыткой (часть 4) — странице: проверить сервер, один раз за восстановление
  const askCheck = () => {
    if (checked) return;
    checked = true;
    post({ type: "asoplay:frame-check", wait: SERVER_WAIT_MS });
  };
  // Сервер не жив (так сказала страница — на проверку или вместо пересоздания): попытки не тратим, ждём её «отвечает»;
  // не дождались — отказ
  const serverDown = () => {
    if (!restoring || refused || waitingServer) return;
    waitingServer = true;
    reloadAsked = false;  // просьба кончилась: страница ответила, что сервер не жив
    [retryTimer, answerTimer].forEach(clearTimeout);
    plate("Нет связи с сервером");
    serverTimer = setTimeout(giveUp, SERVER_WAIT_MS + SERVER_GRACE_MS);
  };
  window.addEventListener("message", (event) => {
    const data = event.data;
    const fromPage = event.source === window.parent && Array.isArray(pageOrigins) && pageOrigins.includes(event.origin);
    if (!fromPage || !data) return;
    // Отказ — только на нашу просьбу, пока показ не вернулся: поздний не ставит «Видео не загрузилось» поверх видео
    if (data.type === "asoplay:frame-reload-no" && reloadAsked) giveUp();
    else if (data.type === "asoplay:frame-down") serverDown();
    else if (data.type === "asoplay:frame-up" && waitingServer) restoreNow();
  });
  // Странице — видна ли панель кадра (скрыта она, только пока видео идёт): значок чата во весь экран гаснет вместе с
  // ней (js/chat/fullscreen.js). Сначала — как есть, дальше — при каждой смене
  if (typeof MutationObserver === "function") {
    let controlsShown = null;
    const sendControls = () => {
      const body = document.body.classList;
      const shown = !(body.contains("playing") && body.contains("controls-hidden"));
      if (shown === controlsShown) return;
      controlsShown = shown;
      post({ type: "asoplay:controls", shown });
    };
    new MutationObserver(sendControls).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    sendControls();
  }
  // Пересозданный кадр: качество — по подписи, скорость — как была (страница передала их в #asoplay)
  const handed = handoff && typeof handoff.quality === "string"
    ? sources.findIndex((item) => item && item.label === handoff.quality) : -1;
  if (handed > 0) {
    currentQuality = handed;
    if (!viaHls) video.src = sources[handed].url;  // hls.js возьмёт его сам (часть 4)
    renderQuality();
  }
  if (handoff && Number.isFinite(handoff.rate) && handoff.rate >= 0.25 && handoff.rate <= 4) {
    rate = video.defaultPlaybackRate = video.playbackRate = handoff.rate;
  }
  // Странице: этот плеер умеет перематывать — минуты в чате серии становятся кнопками, — принимает клавиши, ↑ и ↓ тоже,
  // и возвращает показ после сбоя сам (recover: при нужде просит asoplay:frame-reload); у потока Kodik — своя разметка
  // его кнопок (marks, 04-direct.js)
  const ready = { type: "asoplay:frame-ready", seek: true, keys: true, volumeKeys: true, recover: true };
  if (direct) ready.marks = direct.marks;
  try { parent.postMessage(ready, "*"); } catch (_) {}
  // Первая загрузка: у своего плеера браузера — load(), у hls.js — тем же путём, что восстановление (часть 4): время
  // странице пойдёт с метаданными, ▶ до них пустит показ, когда они придут
  if (viaHls) reloadSource();
  else try { video.load(); } catch (_) {}
  // ▶ или видео нажали, пока этот скрипт шёл по сети (клик поймал frame.html): показ — сейчас, после load() — тот
  // оборвал бы обещанный показ; видео пойдёт, когда подключится поток
  if (document.avEarly) document.removeEventListener("click", document.avEarly, true);
  if (document.documentElement.getAttribute("data-av-early-play") === "1") tryPlay();
  syncToggle();
  syncProgress();
  setTimeout(() => { if (video.paused) showStart(); }, 500);
})();
