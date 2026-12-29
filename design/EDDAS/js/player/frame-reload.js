/*
 * Просьба нашего кадра плеера пересоздать его (asoplay:frame-reload — событие refresh, js/player/remote.js): тем же
 * источником кадр показ не вернул — нужны свежие ссылки. Просьбу берём только от окна нашего кадра, который в
 * frame-ready сказал recover; позиция — конечное число ≥ 0. Вид плеера озвучки выключен (П18, js/player/kinds.js) —
 * переход сразу, с первой просьбы. Первая просьба за 10 минут на серию и адрес кадра — пересоздание, следующая
 * — переход к другому плееру с той же секунды (js/player/midway.js), а не вышло (зритель не хотел показ, вкладка
 * скрыта, некуда) — второе пересоздание; сверх двух — отказ (asoplay:frame-reload-no: «Видео не загрузилось» и
 * «Продолжить»). Сначала — живость сервера (/health/live за 5 с, без базы): не ответил — кадру frame-down, ждать
 * сервер, без счёта. Пока спрашиваем сервер, кадр может сообщить новое желание зрителя (frame-reload-wish) или снять
 * просьбу: показ вернулся сам (frame-reload-cancel). Новое окно кадра — тот же адрес, а после # — громкость, качество
 * и скорость прежнего: тот же адрес до # браузер открыл бы без загрузки, как якорь. Новый кадр скажет frame-ready —
 * перемотка к позиции, а пуск — если зритель хотел показ. Проверка сервера по просьбе кадра (frame-check): не отвечает
 * — кадру frame-down и /health/live каждые 5 с до срока кадра (wait), ответил — frame-up; повтор (▶ зрителя) — сразу.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
export const RELOADS = 2;
export const WINDOW_MS = 10 * 60 * 1000;
export const PROBE_MS = 5000;
export const POLL_MS = 5000;
export const WAIT_MS = 30000;  // срок кадра, если он его не назвал
export const MAX_WAIT_MS = 120000;

/** Решение по просьбе кадра без действий: { reload, time, play, quality, rate, recent } — пересоздать, { refuse } —
 *  отказать, null — не просьба нашего кадра. history — отметки прежних пересозданий этой серии (мс), now — сейчас;
 *  recent — новые отметки серии. play — нет, только если кадр так и сказал; quality — подпись качества (до 32
 *  знаков), иначе пусто; rate — скорость от 0,25 до 4, иначе 1. */
export function decide(data, { fromOurFrame, recover, history, now }) {
  if (!data || data.type !== "asoplay:frame-reload" || !fromOurFrame || !recover) return null;
  const time = data.time;
  if (typeof time !== "number" || !Number.isFinite(time) || time < 0) return null;
  const recent = history.filter((at) => now - at < WINDOW_MS);
  if (recent.length >= RELOADS) return { refuse: true };
  const quality = typeof data.quality === "string" && data.quality.length <= 32 ? data.quality : "";
  const rate = Number.isFinite(data.rate) && data.rate >= 0.25 && data.rate <= 4 ? data.rate : 1;
  return { reload: true, time, play: data.play !== false, quality, rate, recent: [...recent, now] };
}

/** Сервер кадра жив: /health/live по адресу кадра за timeoutMs (без базы: /health на её сбое отвечает до 12 с).
 *  Локально кадр на соседнем имени (localhost и 127.0.0.1), его ответ непрозрачен — пришёл, и этого хватает. */
export async function reachable(frameSrc, { fetchImpl = fetch, timeoutMs = PROBE_MS } = {}) {
  let url;
  try { url = new URL("/health/live", frameSrc); } catch (_) { return false; }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url.href, { mode: "no-cors", cache: "no-store", signal: abort.signal });
    return res.type === "opaque" || res.ok === true;
  } catch (_) {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Пересоздание кадра для Player. message(data, event) — сообщение кадра: true — оно отсюда (просьба, её желание и
 *  снятие, проверка сервера; принято, отказано или не от нашего кадра); ready() — новый кадр сказал frame-ready:
 *  перемотка, и пуск, если зритель хотел показ; forget() — зритель сам открыл кадр заново («Повторить»,
 *  js/player/frame.js): отметки серии и адреса кадра стёрты, счёт пересозданий — с нуля. frameUrl(src, { quality,
 *  rate }) — адрес нового кадра со свежей громкостью; now, probe и later — часы, проверка сервера и таймер (их
 *  подменяют проверки). */
export function bindFrameReload(player, { frameUrl = (src) => src, now = () => Date.now(), probe = reachable,
  later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  const history = new Map();
  let resume = null, asked = null, watching = null;
  // Отметки — на серию и адрес кадра до #: у плеера, на который перешли (js/player/midway.js), свой счёт
  const keyOf = (iframe) =>
    `${player.episodes?.[player.currentEp]?.num ?? ""}|${String(iframe?.src || "").split("#")[0]}`;
  const post = (frame, type) => {
    try { frame.postMessage({ type }, "*"); } catch (_) {}
  };
  const live = (iframe, src) => !player.destroyed && player._iframeEl === iframe && iframe.src === src;
  const checked = (src) => Promise.resolve(probe(src)).catch(() => false);
  const rebuild = (iframe, src, answer) => {
    player._playing = false;
    player._chat?.setPlaying(false);
    player._setSeek(null);
    const fresh = iframe.cloneNode(false);  // те же sandbox, allow, referrerpolicy и класс
    fresh.src = frameUrl(src, { quality: answer.quality, rate: answer.rate });
    iframe.replaceWith(fresh);
    player._iframeEl = fresh;
    resume = { at: answer.time, play: answer.play, frame: fresh, src: fresh.src };
  };
  // Сервер кадра не отвечает: кадру frame-down и /health/live каждые POLL_MS, пока не ответит (frame-up) или не выйдет
  // срок кадра (wait с первого «не отвечает»); кадр сменился — перестаём. Новая просьба того же кадра (▶ зрителя) —
  // проверка сразу, без второй очереди. down — сервер уже не ответил (перед пересозданием), frame-down отправлен
  const watch = (iframe, frame, wait, down = false) => {
    if (watching && watching.iframe === iframe) return watching.again();
    const src = iframe.src;
    let turn = 0, downAt = down ? now() : null;  // null — сервер ещё не подводил
    const self = { iframe, again: () => step(++turn) };
    watching = self;
    const stop = () => { if (watching === self) watching = null; };
    const next = (mine) => later(() => { if (mine === turn) step(++turn); }, POLL_MS);
    const step = (mine) => checked(src).then((ok) => {
      if (mine !== turn) return;  // её обогнала проверка «сразу»
      if (!live(iframe, src)) return stop();
      if (ok) {
        if (downAt !== null) post(frame, "asoplay:frame-up");
        return stop();
      }
      if (downAt === null) {
        downAt = now();
        post(frame, "asoplay:frame-down");
      }
      if (now() - downAt >= wait) return stop();
      next(mine);
    });
    if (down) next(turn);
    else step(turn);
  };
  // Срок ожидания, который назвал кадр: от 0 до MAX_WAIT_MS, иначе WAIT_MS
  const waitOf = (data) => (Number.isFinite(data.wait) && data.wait > 0 && data.wait <= MAX_WAIT_MS
    ? data.wait : WAIT_MS);
  return {
    message(data, event) {
      const type = data && data.type, iframe = player._iframeEl;
      const ours = !!iframe && event.source === player._frameWindow() && player._frameRecover === true;
      if (type === "asoplay:frame-check") {
        if (ours) watch(iframe, event.source, waitOf(data));
        return true;
      }
      if (type === "asoplay:frame-reload-wish" || type === "asoplay:frame-reload-cancel") {
        if (asked && event.source === asked.frame) {
          if (type === "asoplay:frame-reload-wish") asked.answer.play = data.play === true;
          else asked = null;
        }
        return true;
      }
      if (type !== "asoplay:frame-reload") return false;
      const key = keyOf(iframe);
      const answer = decide(data, { fromOurFrame: !!iframe && event.source === player._frameWindow(),
        recover: player._frameRecover === true, history: history.get(key) || [], now: now() });
      if (!answer) return true;
      // Пересоздание за 10 минут уже было — или вид плеера выключен (П18, js/player/kinds.js): тогда переход сразу
      const again = !!answer.refuse || answer.recent.length > 1 || player._kindOff?.() === true;
      if (answer.refuse && !player._midwaySwitch) {
        post(event.source, "asoplay:frame-reload-no");
        return true;
      }
      const src = iframe.src;
      const request = { frame: event.source, answer: { ...answer, time: data.time, play: data.play !== false } };
      asked = request;
      checked(src).then((ok) => {
        // Кадр снял просьбу (показ вернулся сам), зритель сменил серию или ушёл со страницы — просьба устарела
        if (asked !== request || !live(iframe, src)) return;
        asked = null;
        if (!ok) {  // сервер не жив — ни пересоздавать, ни переходить: кадру ждать его, как при проверке, не в счёт
          post(event.source, "asoplay:frame-down");
          return watch(iframe, event.source, WAIT_MS, true);
        }
        // play — последнее желание зрителя (frame-reload-wish, пока ждали сервер)
        if (again && player._midwaySwitch?.(request.answer.time, request.answer.play)) return;
        if (answer.refuse) return post(event.source, "asoplay:frame-reload-no");
        history.set(key, answer.recent);
        rebuild(iframe, src, request.answer);
      });
      return true;
    },
    ready() {
      if (!resume) return;
      const { at, play, frame, src } = resume;
      resume = null;
      // Готов не наш новый кадр — зритель успел сменить серию или плеер: позиция была не его
      if (player._iframeEl === frame && frame.src === src) player._resumePlay(at, { play });
    },
    forget() {
      history.delete(keyOf(player._iframeEl));
    },
  };
}
