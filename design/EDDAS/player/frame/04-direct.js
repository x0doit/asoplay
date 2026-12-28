/*
 * Кадр плеера, часть 4: поток напрямую с CDN (Kodik в нашем кадре, core/modules/player/kodik_own.py) и запасной путь
 * через наш прокси. У источников с запасным адресом (proxy) видео идёт напрямую. Сбой до первого показа — сразу, а
 * после — когда попытки кончились или источник не годится (просьба странице, часть 5): все источники переходят на
 * прокси с той же секунды, попытки — сначала; переход — один на кадр, разбор (3) его не вызывает. Срок ссылок вышел —
 * прокси не поможет (подпись та же): просьба уходит странице, она пересоздаст кадр, сервер даст новые ссылки. Срок —
 * остаток в секундах, посчитанный сервером (часы зрителя могут врать), от загрузки кадра. Своя разметка кнопок —
 * странице с frame-ready (часть 5).
 *
 * Автор: Чепела Даниэль Максимович.
 */
  const direct = @@direct_json@@;
  const expiresAt = direct && direct.expiresIn > 0 ? Date.now() + direct.expiresIn * 1000 : 0;
  let viaProxy = !sources.some((item) => item && item.proxy);
  // true — перешли на прокси (показ заново с той же секунды); false — переходить некуда, незачем или срок вышел
  const toProxy = (why) => {
    if (viaProxy || why === "decode" || why === "no-source") return false;
    if (expiresAt && Date.now() >= expiresAt) return false;
    viaProxy = true;
    sources.forEach((item) => { if (item && item.proxy) item.url = item.proxy; });
    attempts = 0;
    decodeRetried = false;
    restoreNow();
    return true;
  };
