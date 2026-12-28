/*
 * Кадр плеера, часть 2: время и прогресс, пуск и пауза, панель, громкость, качество. Окончание части 2 —
 * 02-events.js: кнопки и полоса, полный экран и картинка в картинке, клавиши, сообщения страницы, события видео.
 * Часть 3 — время над полосой, громкость стрелками ↑ и ↓ и скорость, часть 4 — показ после сбоя и hls.js, часть 5 —
 * просьба странице и конец обёртки кадра.
 *
 * Автор: Чепела Даниэль Максимович.
 */
  const sendTime = () => {
    syncProgress();  // полоса — и во время восстановления: там точка возврата (часть 4)
    if (restoring) return;  // позиция ещё не вернулась: ноль после загрузки затёр бы прогресс
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const time = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    if (duration > 0) send("kodik_player_duration_update", duration);
    if (time >= 0) send("kodik_player_time_update", time);
  };
  const fmt = (value) => {
    value = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    const h = Math.floor(value / 3600);
    const m = Math.floor((value % 3600) / 60);
    const s = value % 60;
    return h ? h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0") : m + ":" + String(s).padStart(2, "0");
  };
  // Позиция и длительность для полосы и клавиш: пока показ восстанавливается (часть 4), у видео метаданных нет —
  // точка возврата и последняя известная длительность
  const shownTime = () => (restoring ? lastTime : Number.isFinite(video.currentTime) ? video.currentTime : 0);
  const shownDuration = () => {
    if (Number.isFinite(video.duration) && video.duration > 0) return video.duration;
    return restoring ? knownLength : 0;
  };
  // Перемотка зрителя и страницы. Пока показ восстанавливается или метаданных нет, seeking может не быть — точку
  // возврата пишем сами: туда часть 4 и вернёт («Продолжить с», минуты чата, пересозданный кадр)
  const seekVideo = (time) => {
    if (restoring || video.readyState < 1) lastTime = time;
    try { video.currentTime = time; } catch (_) {}
  };
  const syncProgress = () => {
    const duration = shownDuration();
    const time = shownTime();
    if (!seeking) seek.value = duration > 0 ? String(Math.min(1000, Math.max(0, Math.round(time / duration * 1000)))) : "0";
    timeText.textContent = fmt(time) + " / " + fmt(duration);
    setSpokenTime(time, duration);
  };
  const showStart = () => { if (video.paused && !video.ended && !restoring) start.classList.remove("hidden"); };
  const hideStart = () => start.classList.add("hidden");
  const syncToggle = () => {
    // Text glyphs like U+25B6 render as colour emoji on phones; the icons are SVG.
    // Пока показ восстанавливается (часть 4), значок — по желанию зрителя: видео стоит на паузе браузера
    const playing = restoring ? wantPlay : !video.paused && !video.ended;
    document.body.classList.toggle("playing", playing);
    if (!playing) {
      document.body.classList.remove("controls-hidden");
      clearTimeout(controlsTimer);
    }
  };
  // Открыто меню качества или скорости (часть 3): панель не прячется, клавиши кадра молчат
  const menuOpen = () => qualityWrap.classList.contains("open") || speedWrap.classList.contains("open");
  const scheduleControlsHide = (delay = 4000) => {
    clearTimeout(controlsTimer);
    if (!video.paused && !video.ended) {
      controlsTimer = setTimeout(() => {
        if (!video.paused && !video.ended && !menuOpen()) {
          document.body.classList.add("controls-hidden");
        }
      }, delay);
    }
  };
  const showControls = () => {
    document.body.classList.remove("controls-hidden");
    scheduleControlsHide();
  };
  const tryPlay = () => {
    if (playAfterRefusal()) return;  // часть 5: после отказа ▶, пробел и клик по видео — это «Продолжить»
    wantPlay = true;
    hideStart();
    if (restoring) {  // пустит часть 4, когда позиция вернётся; ждём страницу — ей тоже (часть 5)
      wished();
      return syncToggle();
    }
    const p = video.play();
    if (p && typeof p.catch === "function") p.catch(showStart);
    scheduleControlsHide();
  };
  const togglePlay = () => {
    // Пока показ восстанавливается (часть 4), видео на паузе браузера: решает желание зрителя, а не video.paused
    if (restoring ? !wantPlay : video.paused || video.ended) tryPlay();
    else {
      wantPlay = false;
      wished();
      video.pause();
      syncToggle();
    }
    showControls();
  };
  const syncVolume = () => {
    volumeRange.value = String(Math.round((video.muted ? 0 : video.volume) * 100));
    document.body.classList.toggle("muted", video.muted || video.volume <= 0);
    mute.setAttribute("aria-label", video.muted || video.volume <= 0 ? "Включить звук" : "Выключить звук");
  };
  // The frame is sandboxed without storage: the page passes the saved volume
  // in the fragment and keeps every change reported below.
  const handoff = (() => {
    const match = /(?:^#|&)asoplay=([^&]*)/.exec(location.hash);
    if (!match) return null;
    try { return JSON.parse(decodeURIComponent(match[1])); } catch (_) { return null; }
  })();
  if (handoff && typeof handoff.volume === "number" && handoff.volume >= 0 && handoff.volume <= 1) {
    video.volume = handoff.volume;
    video.muted = handoff.muted === true;
  }
  syncVolume();
  // Звук: кнопка в панели и клавиша M (часть 2, окончание)
  const toggleMute = () => {
    video.muted = !video.muted;
    if (!video.muted && video.volume <= 0) video.volume = 0.75;
    syncVolume();
    showControls();
  };
  mute.addEventListener("click", toggleMute);
  volumeRange.addEventListener("input", () => {
    const value = Math.min(100, Math.max(0, Number(volumeRange.value) || 0)) / 100;
    video.volume = value;
    video.muted = value <= 0;
    syncVolume();
    showControls();
  });
  const closeQuality = () => {
    if (!qualityWrap.classList.contains("open")) return;
    qualityWrap.classList.remove("open");
    scheduleControlsHide();
  };
  const renderQuality = () => {
    qualityMenu.innerHTML = "";
    const list = Array.isArray(sources) ? sources : [];
    if (!list.length) {
      qualityWrap.classList.add("disabled");
      return;
    }
    qualityBtn.textContent = list[currentQuality] && list[currentQuality].label ? list[currentQuality].label : "Авто";
    if (list.length <= 1) return;
    list.forEach((item, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = item.label || "Авто";
      button.className = index === currentQuality ? "active" : "";
      button.addEventListener("click", () => selectQuality(index));
      qualityMenu.appendChild(button);
    });
  };
  const selectQuality = (index) => {
    const item = sources[index];
    if (!item || !item.url) return;
    currentQuality = index;
    renderQuality();
    closeQuality();
    reloadQuality();  // часть 4: тем же путём, что и восстановление, — с позиции и без нуля странице
    showControls();
  };
  renderQuality();
  qualityBtn.addEventListener("click", () => {
    if (!Array.isArray(sources) || sources.length <= 1) return;
    qualityWrap.classList.toggle("open");
    document.body.classList.remove("controls-hidden");
    if (qualityWrap.classList.contains("open")) clearTimeout(controlsTimer);
    else scheduleControlsHide();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!qualityWrap.contains(event.target)) closeQuality();
  }, true);
