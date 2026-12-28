/*
 * Клавиши плеера, когда фокус на странице: ← и → — на 5 с назад и вперёд, пробел — пауза и пуск, ↑ и ↓ — громкость,
 * F — во весь экран, M — звук (F и M — по месту клавиши, e.code: и в русской раскладке; зажатые — один раз).
 * Страница передаёт клавишу нашему кадру (asoplay:key), а с фокусом в кадре он ловит её сам; ↑ и ↓ для Kodik идут через
 * его API (громкость меняет Player). Набор текста (поле ввода, textarea, select, contenteditable — чат серии, поиск) и
 * открытое окно клавиш не отдают; пробел на кнопке или ссылке нажимает её, ↑ и ↓ в меню и списке ходят по пунктам, как
 * обычно. ↑ и ↓ — по правилу, как у YouTube (volumeKeysToPlayer): видео играет или плеер во весь экран — громкость; на
 * паузе — громкость, если последним нажимали по блоку плеера или фокус ушёл в его кадр, а после нажатия по странице и
 * после загрузки — листают страницу. Страница не листается от клавиши, только когда она ушла плееру.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
const KEYS = {
  ArrowLeft: "ArrowLeft", ArrowRight: "ArrowRight", ArrowUp: "ArrowUp", ArrowDown: "ArrowDown", " ": "Space",
};
const CODES = { KeyF: "KeyF", KeyM: "KeyM" };
const VOLUME = new Set(["ArrowUp", "ArrowDown"]);
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable='false'])";
const CONTROL = "a[href], button, summary, [role='button'], [role='link'], [role='menuitem'], [tabindex]";
const LIST = "[role='menu'], [role='listbox']";

/** Отдать ли ↑ и ↓ плееру: видео играет или плеер во весь экран — да; на паузе — только если последним нажимали
 *  по плееру (lastTouch "player"); после нажатия по странице ("page") и до первого нажатия (null) — нет. */
export function volumeKeysToPlayer({ playing, fullscreen, lastTouch }) {
  return !!(playing || fullscreen || lastTouch === "player");
}

/** Слушать клавиши страницы. player() — куда клавиша: { frame — окно нашего кадра, volumeKeys — кадр берёт ↑ и ↓ } или
 *  { volume(dir) — громкость другого плеера на шаг вверх (1) или вниз (-1) }; null — плеера нет. state: playing() —
 *  видео играет, fullscreen() — плеер во весь экран, box — селектор блока плеера (его кнопки, выбор серии). Ответ —
 *  отписка. */
export function bindPlayerKeys(player, state = {}) {
  // "player" — последним нажимали по блоку плеера или фокус ушёл в его кадр; "page" — по странице; null — ещё нет
  let lastTouch = null;
  let pressed = null;  // где последний раз нажимали мышью или пальцем
  const inBox = (el) => !!(state.box && el?.closest?.(state.box));
  const onPress = (e) => { pressed = e.target; lastTouch = inBox(e.target) ? "player" : "page"; };
  // Фокус, который браузер ставит при нажатии, — на сам элемент или его контейнер (main с tabindex=-1, он вне блока
  // плеера), — нажатие не перебивает; в счёт фокус с клавиатуры (Tab) и скриптом в другое место
  const onFocus = (e) => {
    if (pressed && e.target?.contains?.(pressed)) return;
    pressed = null;
    lastTouch = inBox(e.target) ? "player" : "page";
  };
  // Нажатие внутри кадра странице не видно: окно теряет фокус, а фокус страницы — на iframe плеера
  const onBlur = () => setTimeout(() => {
    const el = document.activeElement;
    if (el?.tagName === "IFRAME" && inBox(el)) lastTouch = "player";
  }, 0);
  const onKeydown = (e) => {
    const key = KEYS[e.key] || CODES[e.code];
    if (!key || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.repeat && (key === "KeyF" || key === "KeyM")) return;
    const target = player();
    if (!target) return;
    const el = document.activeElement;
    if (el?.closest?.(TYPING) || el?.isContentEditable || document.querySelector("[aria-modal='true']")) return;
    const onControl = el && el !== document.body && el.closest?.(CONTROL);
    if (key === "Space" && onControl) return;
    if (VOLUME.has(key)) {
      if (onControl && el.closest?.(LIST)) return;
      if (!volumeKeysToPlayer({ playing: state.playing?.(), fullscreen: state.fullscreen?.(), lastTouch })) return;
      if (target.frame && target.volumeKeys) target.frame.postMessage({ type: "asoplay:key", key }, "*");
      else if (typeof target.volume === "function") target.volume(key === "ArrowUp" ? 1 : -1);
      else return;
    } else {
      if (!target.frame) return;
      target.frame.postMessage({ type: "asoplay:key", key }, "*");
    }
    e.preventDefault();
  };
  document.addEventListener("keydown", onKeydown);
  document.addEventListener("pointerdown", onPress, true);
  document.addEventListener("focusin", onFocus, true);
  window.addEventListener("blur", onBlur);
  return () => {
    document.removeEventListener("keydown", onKeydown);
    document.removeEventListener("pointerdown", onPress, true);
    document.removeEventListener("focusin", onFocus, true);
    window.removeEventListener("blur", onBlur);
  };
}
