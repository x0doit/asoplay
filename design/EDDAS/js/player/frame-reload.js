/*
 * Просьба нашего кадра плеера пересоздать его (asoplay:frame-reload из player/frame/05-page.js): тем же источником
 * кадр показ не вернул — нужны свежие ссылки. Просьбу берём только от окна нашего кадра, который в frame-ready сказал
 * recover; позиция — конечное число ≥ 0. Не больше двух пересозданий за 10 минут на серию — сверх того кадру отказ
 * (asoplay:frame-reload-no): он покажет «Видео не загрузилось» и «Продолжить». Сервер кадра не отвечает (/health за
 * 5 с) — тоже отказ, но без счёта: новый кадр не загрузился бы, и в окне плеера встала бы страница ошибки браузера.
 * Пересоздаём новым окном кадра с тем же адресом, а после # — нынешняя громкость, качество и скорость прежнего кадра:
 * тот же адрес до # браузер в том же окне открыл бы без загрузки, как переход по якорю. Новый кадр скажет frame-ready —
 * перемотка к позиции, а пуск — только если зритель хотел показ.
 *
 * Автор: Чепела Даниил Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */
export const RELOADS = 2;
export const WINDOW_MS = 10 * 60 * 1000;
export const PROBE_MS = 5000;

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

/** Сервер кадра отвечает: /health по адресу кадра за timeoutMs. Локально кадр на соседнем имени (localhost и
 *  127.0.0.1), его ответ непрозрачен — пришёл, и этого хватает. */
export async function reachable(frameSrc, { fetchImpl = fetch, timeoutMs = PROBE_MS } = {}) {
  let url;
  try { url = new URL("/health", frameSrc); } catch (_) { return false; }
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

/** Пересоздание кадра для Player. message(data, event) — просьба кадра: true — это она (принята, отказана или не
 *  от нашего кадра); ready() — новый кадр сказал frame-ready: перемотка, и пуск, если зритель хотел показ.
 *  frameUrl(src, { quality, rate }) — адрес нового кадра со свежей громкостью; now и probe — часы и проверка сервера
 *  (их подменяют проверки). */
export function bindFrameReload(player, { frameUrl = (src) => src, now = () => Date.now(), probe = reachable } = {}) {
  const history = new Map();
  let resume = null;
  const refuse = (frame) => {
    try { frame.postMessage({ type: "asoplay:frame-reload-no" }, "*"); } catch (_) {}
  };
  const rebuild = (iframe, src, answer) => {
    player._playing = false;
    player._setSeek(null);
    const fresh = iframe.cloneNode(false);  // те же sandbox, allow, referrerpolicy и класс
    fresh.src = frameUrl(src, { quality: answer.quality, rate: answer.rate });
    iframe.replaceWith(fresh);
    player._iframeEl = fresh;
    resume = { at: answer.time, play: answer.play, frame: fresh, src: fresh.src };
  };
  return {
    message(data, event) {
      if (!data || data.type !== "asoplay:frame-reload") return false;
      const iframe = player._iframeEl;
      const episode = String(player.episodes?.[player.currentEp]?.num ?? "");
      const answer = decide(data, { fromOurFrame: !!iframe && event.source === iframe.contentWindow,
        recover: player._frameRecover === true, history: history.get(episode) || [], now: now() });
      if (!answer) return true;
      if (answer.refuse) {
        refuse(event.source);
        return true;
      }
      const src = iframe.src;
      Promise.resolve(probe(src)).catch(() => false).then((ok) => {
        // Пока спрашивали сервер, зритель сменил серию или ушёл со страницы — просьба устарела
        if (player.destroyed || player._iframeEl !== iframe || iframe.src !== src) return;
        if (!ok) {
          refuse(event.source);
          return;
        }
        history.set(episode, answer.recent);
        rebuild(iframe, src, answer);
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
  };
}
