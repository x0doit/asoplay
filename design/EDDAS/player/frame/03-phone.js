/*
 * Кадр плеера, часть 3, телефон. Тап пальцем по видео — панель: спрятана — показать, видна — спрятать (пока видео
 * стоит, она видна всегда). Двойной тап слева или справа — на 10 с назад или вперёд, у того края подсказка «−10 с»
 * или «+10 с»; пока она видна, каждый тап у того же края — ещё 10 с. Двойной тап панель не меняет, посередине — не
 * перематывает. Мышь и перо — как прежде (часть 2): щелчок — пауза и пуск, двойной — во весь экран; события мыши,
 * которые браузер шлёт вслед за тапом (touched), — не мышь.
 * Громкость, которую браузер из страницы не меняет (iPhone и iPad: только кнопками устройства, volume всегда 1), —
 * без ползунка, звук — кнопкой. Свой экран страницы (js/shared/screen.js) — кнопка «Плеер iPhone» (родной экран
 * видео, запасной) и значок «Свернуть» у кнопки полного экрана.
 *
 * Автор: Чепела Даниэль Максимович.
 */
  const TAP_STEP = 10;  // с за тап
  const TAP_GAP = 300;  // мс: второй тап позже — уже не двойной
  const TAP_SLOP = 12;  // px: палец ушёл дальше — это не тап
  const RIPPLE_MS = 700;  // столько подсказка видна после последнего тапа
  let touchedAt = -Infinity;
  let tapDown = null;  // где палец коснулся видео
  let lastTap = null;  // прошлый тап: время, край (−1 слева, 1 справа, 0 посередине), спрятана ли была панель
  let tapRun = null;  // перемотка тапами: край, сумма и таймер подсказки
  const touched = () => performance.now() - touchedAt < 800;
  const panelHidden = () => document.body.classList.contains("controls-hidden");
  // Спрятать панель — только пока видео идёт и меню закрыты
  const setPanel = (hidden) => {
    if (!hidden || video.paused || video.ended || menuOpen()) { showControls(); return; }
    clearTimeout(controlsTimer);
    document.body.classList.add("controls-hidden");
  };
  const tapSeek = (side) => {
    stepBy(side * TAP_STEP);
    if (!tapRun || tapRun.side !== side) {
      if (tapRun) clearTimeout(tapRun.timer);
      tapRun = { side, total: 0, timer: 0 };
    }
    tapRun.total += TAP_STEP;
    ripple.classList.toggle("is-back", side < 0);
    ripple.classList.toggle("is-fwd", side > 0);
    ripple.setAttribute("data-step", (side < 0 ? "−" : "+") + tapRun.total + " с");
    ripple.hidden = false;
    clearTimeout(tapRun.timer);
    tapRun.timer = setTimeout(() => { ripple.hidden = true; tapRun = null; }, RIPPLE_MS);
  };
  video.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "touch") tapDown = { x: event.clientX, y: event.clientY };
  });
  video.addEventListener("pointercancel", () => { tapDown = null; });
  video.addEventListener("pointerup", (event) => {
    if (event.pointerType !== "touch") return;
    touchedAt = performance.now();
    const from = tapDown;
    tapDown = null;
    if (!from || Math.abs(event.clientX - from.x) > TAP_SLOP || Math.abs(event.clientY - from.y) > TAP_SLOP) return;
    const x = event.clientX / (innerWidth || 1);
    const side = x < 0.4 ? -1 : x > 0.6 ? 1 : 0;
    const twin = !!lastTap && touchedAt - lastTap.at < TAP_GAP && lastTap.side === side;
    if (side && (twin || (tapRun && tapRun.side === side))) {
      if (twin) setPanel(lastTap.hidden);  // первый тап двойного панель трогал — как было до него
      lastTap = null;
      tapSeek(side);
      return;
    }
    lastTap = { at: touchedAt, side, hidden: panelHidden() };
    setPanel(!lastTap.hidden);
  });
  // Громкость из страницы не меняется — ползунка нет
  const volumeProbe = document.createElement("video");
  volumeProbe.volume = 0.5;
  document.body.classList.toggle("fixed-volume", volumeProbe.volume !== 0.5);
  // Свой экран страницы: страница сказала, что карточка на нём (asoplay:fullscreen-state, часть 2)
  const syncScreen = () => {
    const own = pageFullscreen && pageOwn;
    document.body.classList.toggle("own-screen", own);
    native.hidden = !(own && typeof video.webkitEnterFullscreen === "function");
    fullscreen.setAttribute("aria-label", own ? "Свернуть" : "Во весь экран");
  };
  native.addEventListener("click", () => {
    try { video.webkitEnterFullscreen(); } catch (_) {}  // метаданных ещё нет — Safari откажет, панель останется
    showControls();
  });
