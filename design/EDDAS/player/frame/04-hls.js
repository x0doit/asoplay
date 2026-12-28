/*
 * Кадр плеера, часть 4, источник показу. Свой плеер браузера (MP4, HLS у Safari и Chrome) — адрес видео и загрузка.
 * HLS, который браузер сам не играет, — hls.js с нашего адреса (файл с версией в адресе браузер кеширует на год):
 * новый плеер на каждый источник, с позиции возврата — лишний кусок с начала не качается. До первого пуска он берёт
 * один кусок (длительность и метаданные, как preload="metadata"), в показе держит минуту вперёд и полторы назад.
 * Сбои, после которых hls.js сам уже не грузит, идут в путь части 4: сеть — retry(), разбор — как MediaError 3 (если
 * видео само не в ошибке: её разберёт обработчик error), прочее — источник не годится; скрипт не загрузился — как
 * сеть. Куски потока — данные для сторожа зависания (dataCame).
 *
 * Автор: Чепела Даниэль Максимович.
 */
  const AHEAD_S = 60;  // запас вперёд в показе; у hls.js без предела — до 600 с (60 МБ потока)
  const IDLE_S = 1;  // до первого пуска — один кусок
  let hls = null, hlsScript = null, hlsUrl = "";
  const hlsFailed = (type) => {
    const types = window.Hls.ErrorTypes;
    if (type === types.NETWORK_ERROR) return retry();
    if (type === types.MEDIA_ERROR) {
      if (video.error) return;
      if (decodeRetried) return askPage("decode");
      decodeRetried = true;
      return retry();
    }
    askPage("source");
  };
  const attachHls = () => {
    const Hls = window.Hls;
    if (!Hls || !Hls.isSupported()) return askPage("source");
    const own = new Hls({
      startPosition: lastTime > 0 ? lastTime : -1,
      maxMaxBufferLength: wantPlay ? AHEAD_S : IDLE_S,
      backBufferLength: 90,
      enableInterstitialPlayback: false,
    });
    hls = own;
    // События снятого плеера не в счёт: новый уже грузит тот же или другой источник
    own.on(Hls.Events.FRAG_LOADED, () => { if (hls === own) dataCame(); });
    own.on(Hls.Events.ERROR, (_, data) => { if (hls === own && data && data.fatal) hlsFailed(data.type); });
    own.loadSource(hlsUrl);
    own.attachMedia(video);
  };
  // Источник показу (часть 4: reloadSource). Скрипта hls.js ещё нет — грузим его один раз, он возьмёт последний адрес
  const setSource = (url) => {
    if (!viaHls) {
      video.src = url;
      try { video.load(); } catch (_) {}
      return;
    }
    hlsUrl = url;
    if (hls) {
      hls.destroy();
      hls = null;
    }
    if (window.Hls) return attachHls();
    if (hlsScript) return;
    hlsScript = document.createElement("script");
    hlsScript.src = hlsSrc;
    hlsScript.onload = () => { hlsScript = null; attachHls(); };
    hlsScript.onerror = () => { hlsScript = null; retry(); };
    document.head.appendChild(hlsScript);
  };
  // Зритель пустил показ — запас вперёд на минуту
  video.addEventListener("play", () => { if (hls) hls.config.maxMaxBufferLength = AHEAD_S; });
