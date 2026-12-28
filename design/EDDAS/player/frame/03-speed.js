/*
 * Кадр плеера, часть 3, скорость: кнопка «1×» в панели и меню 0,5–2×, как у качества. Выбранную скорость держат и
 * восстановление после сбоя (часть 4, rate), и пересозданный кадр (часть 5, #asoplay).
 *
 * Автор: Чепела Даниэль Максимович.
 */
  const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  // «1,25×»: дробь — с запятой
  const speedLabel = (value) => String(Math.round(value * 100) / 100).replace(".", ",") + "×";
  const renderSpeed = () => {
    const now = video.playbackRate;
    speedBtn.textContent = speedLabel(now);
    speedMenu.innerHTML = "";
    SPEEDS.forEach((value) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = speedLabel(value);
      button.className = value === now ? "active" : "";
      button.addEventListener("click", () => selectSpeed(value));
      speedMenu.appendChild(button);
    });
  };
  const closeSpeed = () => {
    if (!speedWrap.classList.contains("open")) return;
    speedWrap.classList.remove("open");
    scheduleControlsHide();
  };
  // Скорость — видео сейчас и восстановлению: после загрузки источника оно ставит rate (часть 4)
  const selectSpeed = (value) => {
    rate = value;
    video.playbackRate = value;
    renderSpeed();
    closeSpeed();
    showControls();
  };
  speedBtn.addEventListener("click", () => {
    speedWrap.classList.toggle("open");
    document.body.classList.remove("controls-hidden");
    if (speedWrap.classList.contains("open")) clearTimeout(controlsTimer);
    else scheduleControlsHide();
  });
  document.addEventListener("pointerdown", (event) => {
    if (!speedWrap.contains(event.target)) closeSpeed();
  }, true);
  video.addEventListener("ratechange", renderSpeed);
  renderSpeed();
