/*
 * Кадр плеера, часть 2, окончание (начало — 02-controls.js, обёртка кадра у них общая): кнопки и полоса, полный
 * экран, указатель и контекстное меню для страницы, клавиши, сообщения страницы, события видео.
 *
 * Автор: Чепела Даниил Максимович.
 */
  start.addEventListener("click", tryPlay);
  shot.addEventListener("click", () => { captureScreenshot(); showControls(); });
  toggle.addEventListener("click", togglePlay);
  video.addEventListener("click", togglePlay);
  seek.addEventListener("input", () => {
    const duration = shownDuration();
    if (duration > 0) seekVideo(duration * (Number(seek.value) || 0) / 1000);
    showControls();
  });
  seek.addEventListener("pointerdown", () => { seeking = true; });
  seek.addEventListener("pointerup", () => { seeking = false; syncProgress(); });
  seek.addEventListener("change", () => { seeking = false; syncProgress(); });
  // Во весь экран раскрывает страница — карточку плеера с полосками и колонкой чата серии. Не смогла (браузер не
  // передал ей нажатие) или молчит 600 мс (вкладка со старым кодом) — кадр раскрывается сам; на iPhone — родной режим
  // видео. Раскрыта ли страница, видно и по размеру кадра: ответ страницы может не пройти проверку адреса. Рядом с
  // колонкой чата кадр уже экрана — в счёт вся высота экрана и больше половины его ширины
  let pageFullscreen = false;
  let askTimer = 0;
  const screenSized = () => Math.abs(innerHeight - screen.height) < 8 && innerWidth > screen.width / 2;
  const ownFullscreen = () => {
    const root = document.documentElement;
    if (!document.fullscreenElement && root.requestFullscreen) root.requestFullscreen().catch(() => {});
  };
  const toggleFullscreen = () => {
    const root = document.documentElement;
    if (document.fullscreenElement) {
      document.exitFullscreen && document.exitFullscreen();
    } else if (!root.requestFullscreen && video.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    } else {
      const leaving = pageFullscreen || screenSized();
      try { parent.postMessage({ type: "asoplay:fullscreen" }, "*"); } catch (_) {}
      clearTimeout(askTimer);
      if (!leaving) askTimer = setTimeout(() => { if (!screenSized()) ownFullscreen(); }, 600);
    }
    showControls();
  };
  fullscreen.addEventListener("click", toggleFullscreen);
  video.addEventListener("dblclick", toggleFullscreen);
  document.addEventListener("mousemove", showControls, true);
  document.addEventListener("pointermove", showControls, true);
  document.addEventListener("focusin", showControls, true);
  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    showControls();
    try { parent.postMessage({ type: "asoplay:player-pointerdown" }, "*"); } catch (_) {}
  }, true);
  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    try { parent.postMessage({ type: "asoplay:player-context-menu", x: event.clientX, y: event.clientY }, "*"); } catch (_) {}
  }, true);
  // Клавиши, как в привычных плеерах: ← и → — на 5 с назад и вперёд (панель видна миг), пробел — пауза и пуск,
  // ↑ и ↓ — громкость (часть 3). Фокус в кадре — ловит он сам; фокус на странице — клавишу присылает она
  // (asoplay:key, ниже)
  const KEYS = {
    ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", " ": "Space",
  };
  const pressKey = (key) => {
    if (key === "Space") { togglePlay(); return; }
    if (key === "ArrowUp" || key === "ArrowDown") { stepVolume(key === "ArrowUp" ? 1 : -1); return; }
    const duration = shownDuration();
    const time = shownTime() + (key === "ArrowRight" ? 5 : -5);
    seekVideo(Math.max(0, duration > 0 ? Math.min(time, duration - 1) : time));
    syncProgress();
    document.body.classList.remove("controls-hidden");
    scheduleControlsHide(1500);
  };
  document.addEventListener("keydown", (event) => {
    const key = KEYS[event.key];
    if (!key || event.ctrlKey || event.metaKey || event.altKey || qualityWrap.classList.contains("open")) return;
    // Ползунок громкости стрелками меняет громкость — его родное дело
    if (key !== "Space" && event.target === volumeRange) return;
    event.preventDefault();
    pressKey(key);
  });
  window.addEventListener("message", (event) => {
    const data = event && event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "asoplay:capture-screenshot") { captureScreenshot(); return; }
    if (event.source !== window.parent || !Array.isArray(pageOrigins) || !pageOrigins.includes(event.origin)) return;
    if (data.type === "asoplay:seek" && Number.isFinite(data.time) && data.time >= 0) {
      const duration = shownDuration();
      seekVideo(duration > 0 ? Math.min(data.time, Math.max(0, duration - 1)) : data.time);
      syncProgress();
      showControls();
    } else if (data.type === "asoplay:fullscreen-state") {
      pageFullscreen = data.on === true;
      clearTimeout(askTimer);
      if (data.failed === true) ownFullscreen();
    } else if (data.type === "asoplay:key" && Object.values(KEYS).includes(data.key)) {
      pressKey(data.key);
    } else if (data.type === "asoplay:play") {
      // «Продолжить с»: страница перемотала и просит пустить
      tryPlay();
    }
  });
  video.addEventListener("loadedmetadata", sendTime);
  video.addEventListener("durationchange", sendTime);
  video.addEventListener("canplay", () => { sendTime(); if (video.paused) showStart(); });
  video.addEventListener("timeupdate", sendTime);
  video.addEventListener("volumechange", () => {
    syncVolume();
    send("kodik_player_volume_change", { volume: video.volume, muted: video.muted });
  });
  video.addEventListener("playing", () => { hideStart(); syncToggle(); scheduleControlsHide(); });
  video.addEventListener("play", () => { syncToggle(); scheduleControlsHide(); send("kodik_player_play"); });
  video.addEventListener("pause", () => { syncToggle(); send("kodik_player_pause"); showStart(); });
  video.addEventListener("ended", () => send("kodik_player_video_ended"));
  video.addEventListener("error", () => {
    if (recoverFromError()) return;  // часть 4: показ возвращается сам
    showStart();
    document.body.classList.remove("controls-hidden");
  });
  setInterval(sendTime, 1000);
