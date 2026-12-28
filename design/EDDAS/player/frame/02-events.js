/*
 * Кадр плеера, часть 2, окончание (начало — 02-controls.js, обёртка кадра у них общая): кнопки и полоса, полный
 * экран, картинка в картинке, указатель и контекстное меню для страницы, клавиши, сообщения страницы, события видео.
 * Палец по видео — часть 3 (03-phone.js): щелчки мыши, которые браузер шлёт вслед за тапом (touched), здесь не в счёт.
 *
 * Автор: Чепела Даниэль Максимович.
 */
  start.addEventListener("click", tryPlay);
  shot.addEventListener("click", () => { captureScreenshot(); showControls(); });
  toggle.addEventListener("click", togglePlay);
  video.addEventListener("click", () => { if (!touched()) togglePlay(); });
  seek.addEventListener("input", () => {
    const duration = shownDuration();
    if (duration > 0) seekVideo(duration * (Number(seek.value) || 0) / 1000);
    showControls();
  });
  seek.addEventListener("pointerdown", () => { seeking = true; });
  seek.addEventListener("pointerup", () => { seeking = false; syncProgress(); });
  seek.addEventListener("change", () => { seeking = false; syncProgress(); });
  // Во весь экран раскрывает страница — карточку плеера с полосками и колонкой чата серии. Не смогла (браузер не
  // передал ей нажатие) или молчит 600 мс (вкладка со старым кодом) — кадр раскрывается сам. Где браузер раскрывает
  // только само видео (Safari на iPhone), у страницы свой экран (js/shared/screen.js) — она говорит о нём заранее
  // (own в asoplay:fullscreen-state); не сказала (вкладка со старым кодом) — родной режим видео, как раньше. Раскрыта
  // ли страница, видно и по размеру кадра: ответ страницы может не пройти проверку адреса. Рядом с колонкой чата кадр
  // уже экрана — в счёт вся высота экрана и больше половины его ширины
  let pageFullscreen = false;
  let pageOwn = false;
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
    } else if (!root.requestFullscreen && video.webkitEnterFullscreen && !pageOwn) {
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
  video.addEventListener("dblclick", () => { if (!touched()) toggleFullscreen(); });
  // Картинка в картинке: обычный API (Chrome, Edge, Safari) или webkitSetPresentationMode (старый Safari); браузер её
  // не умеет (Firefox: у него своя кнопка поверх видео) — кнопки нет
  const pipApi = document.pictureInPictureEnabled === true && typeof video.requestPictureInPicture === "function";
  const pipWebkit = !pipApi && typeof video.webkitSetPresentationMode === "function"
    && typeof video.webkitSupportsPresentationMode === "function"
    && video.webkitSupportsPresentationMode("picture-in-picture");
  pip.hidden = !(pipApi || pipWebkit);
  pip.addEventListener("click", () => {
    if (pipApi && document.pictureInPictureElement) document.exitPictureInPicture().catch(() => {});
    else if (pipApi) video.requestPictureInPicture().catch(() => {});
    else if (pipWebkit) {
      const on = video.webkitPresentationMode === "picture-in-picture";
      video.webkitSetPresentationMode(on ? "inline" : "picture-in-picture");
    }
    showControls();
  });
  // Движение и нажатие показывают панель; палец по видео правит ею сам (часть 3), и события мыши вслед за тапом тоже
  const wake = (event) => {
    if (event.target !== video || (event.pointerType !== "touch" && !touched())) showControls();
  };
  document.addEventListener("mousemove", wake, true);
  document.addEventListener("pointermove", wake, true);
  document.addEventListener("focusin", showControls, true);
  document.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    wake(event);
    try { parent.postMessage({ type: "asoplay:player-pointerdown" }, "*"); } catch (_) {}
  }, true);
  document.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    try { parent.postMessage({ type: "asoplay:player-context-menu", x: event.clientX, y: event.clientY }, "*"); } catch (_) {}
  }, true);
  // Клавиши, как в привычных плеерах: ← и → — на 5 с назад и вперёд (панель видна миг), пробел — пауза и пуск,
  // ↑ и ↓ — громкость (часть 3), F — во весь экран, M — звук; F и M — по месту клавиши (event.code), и в русской
  // раскладке. Фокус в кадре — ловит он сам; фокус на странице — клавишу присылает она (asoplay:key, ниже)
  const KEYS = {
    ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", " ": "Space",
  };
  const CODES = { KeyF: "KeyF", KeyM: "KeyM" };
  // На delta секунд от показанного времени, в пределах серии (стрелки и двойной тап, часть 3)
  const stepBy = (delta) => {
    const duration = shownDuration();
    const time = shownTime() + delta;
    seekVideo(Math.max(0, duration > 0 ? Math.min(time, duration - 1) : time));
    syncProgress();
  };
  const pressKey = (key) => {
    if (key === "Space") { togglePlay(); return; }
    if (key === "KeyF") { toggleFullscreen(); return; }
    if (key === "KeyM") { toggleMute(); showLevel(); return; }
    if (key === "ArrowUp" || key === "ArrowDown") { stepVolume(key === "ArrowUp" ? 1 : -1); return; }
    stepBy(key === "ArrowRight" ? 5 : -5);
    document.body.classList.remove("controls-hidden");
    scheduleControlsHide(1500);
  };
  document.addEventListener("keydown", (event) => {
    const key = KEYS[event.key] || CODES[event.code];
    if (!key || event.ctrlKey || event.metaKey || event.altKey || menuOpen()) return;
    if (event.repeat && (key === "KeyF" || key === "KeyM")) return;  // зажатая F не мигает полным экраном
    // Ползунок громкости стрелками меняет громкость — его родное дело
    if (key.indexOf("Arrow") === 0 && event.target === volumeRange) return;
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
      pageOwn = data.own === true;
      clearTimeout(askTimer);
      if (data.failed === true) ownFullscreen();
      syncScreen();  // часть 3: «Плеер iPhone» и значок «Свернуть» на своём экране страницы
    } else if (data.type === "asoplay:key"
      && (Object.values(KEYS).includes(data.key) || Object.values(CODES).includes(data.key))) {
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
