/*
 * Кадр плеера, часть 3: время над полосой перемотки, время словами для чтецов экрана, громкость стрелками ↑ и ↓ с
 * коротким показом уровня; в конце — сигнал странице и первый показ (закрывает обёртку кадра из части 1).
 *
 * Автор: Чепела Даниил Максимович.
 */
  const tip = document.getElementById("av-tip");
  const level = document.getElementById("av-level");
  // Ползунок input range: его середина ходит от края до края минус половина ширины ползунка с каждой стороны
  const THUMB = 16;
  let levelTimer = 0;
  // Слова для чтеца экрана: «4 минуты 35 секунд»
  const plural = (n, one, few, many) => {
    const tens = n % 100, ones = n % 10;
    if (ones === 1 && tens !== 11) return one;
    return ones >= 2 && ones <= 4 && (tens < 12 || tens > 14) ? few : many;
  };
  const spoken = (value) => {
    value = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
    const h = Math.floor(value / 3600), m = Math.floor((value % 3600) / 60), s = value % 60;
    const parts = [];
    if (h) parts.push(h + " " + plural(h, "час", "часа", "часов"));
    if (m) parts.push(m + " " + plural(m, "минута", "минуты", "минут"));
    if (s || !parts.length) parts.push(s + " " + plural(s, "секунда", "секунды", "секунд"));
    return parts.join(" ");
  };
  // Время полосы словами: «4 минуты 35 секунд из 20 минут»; длительности нет (прямой эфир) — только текущее
  const setSpokenTime = (time, duration) => {
    seek.setAttribute("aria-valuetext", duration > 0 ? spoken(time) + " из " + spoken(duration) : spoken(time));
  };
  const knownDuration = () => (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
  // Доля полосы под точкой x: 0 — начало, 1 — конец
  const fractionAt = (x) => {
    const rect = seek.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - rect.left - THUMB / 2) / Math.max(1, rect.width - THUMB)));
  };
  // Подсказка над полосой: время, куда приведёт нажатие (полоса шагает по 1/1000 длительности); у краёв кадра не
  // вылезает; длительности нет — подсказки нет
  const showTip = (fraction) => {
    const duration = knownDuration();
    if (!duration) { tip.hidden = true; return; }
    const rect = seek.getBoundingClientRect();
    tip.textContent = fmt(duration * Math.round(Math.min(1, Math.max(0, fraction)) * 1000) / 1000);
    tip.hidden = false;
    const half = tip.offsetWidth / 2;
    const x = rect.left + THUMB / 2 + fraction * Math.max(1, rect.width - THUMB);
    tip.style.left = Math.min(innerWidth - half - 4, Math.max(half + 4, x)) + "px";
    tip.style.top = (rect.top - 8) + "px";
  };
  const hideTip = () => { tip.hidden = true; };
  // Мышь — время точки под курсором; палец и перетаскивание — время ползунка, пока его тянут
  seek.addEventListener("pointermove", (event) => {
    if (seeking) showTip(Number(seek.value) / 1000);
    else if (event.pointerType === "mouse") showTip(fractionAt(event.clientX));
  });
  seek.addEventListener("input", () => { if (seeking) showTip(Number(seek.value) / 1000); });
  seek.addEventListener("pointerleave", () => { if (!seeking) hideTip(); });
  seek.addEventListener("pointerup", (event) => { if (event.pointerType !== "mouse") hideTip(); });
  seek.addEventListener("pointercancel", hideTip);
  seek.addEventListener("change", () => { if (!seek.matches(":hover")) hideTip(); });
  // Громкость ±5 % от слышимой (выключенный звук — 0): вверх из «выключено» включает звук, вниз до нуля — выключает
  const stepVolume = (dir) => {
    const heard = video.muted ? 0 : video.volume;
    const next = Math.min(1, Math.max(0, Math.round((heard + dir * 0.05) * 100) / 100));
    video.volume = next;
    video.muted = next <= 0;
    syncVolume();
    level.textContent = next > 0 ? "Громкость " + Math.round(next * 100) + " %" : "Звук выключен";
    level.hidden = false;
    clearTimeout(levelTimer);
    levelTimer = setTimeout(() => { level.hidden = true; }, 1000);
    document.body.classList.remove("controls-hidden");
    scheduleControlsHide(1500);
  };
  // Странице: этот плеер умеет перематывать — минуты в чате серии становятся кнопками — и принимает клавиши, ↑ и ↓ тоже
  try { parent.postMessage({ type: "asoplay:frame-ready", seek: true, keys: true, volumeKeys: true }, "*"); } catch (_) {}
  try { video.load(); } catch (_) {}
  syncToggle();
  syncProgress();
  setTimeout(() => { if (video.paused) showStart(); }, 500);
})();
