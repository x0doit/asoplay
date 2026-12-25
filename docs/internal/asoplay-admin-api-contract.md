# Админ-API AsoPlay для раздела «AsoPlay» в /cpanel (этап 4, пункт 10) — контракт для движка

Готово на стороне AsoPlay 30.10.2026 (локально, `http://127.0.0.1:8787/api/admin/…`). Код — `core/admin/` (вход `router.py` и части `auth`, `reports`, `audit`, `settings`, `titles`, `summary`, `health`),
`server/site_settings.py`, `server/video_reports.py`, проверки — `tools/test-admin-api.py`.

## Подпись (отличие от задачи: id администратора входит в подпись)

```
X-AsoPlay-Admin-User: {id администратора Anime Social}
X-AsoPlay-Admin: "{ts}.{hex}"
hex = hash_hmac('sha256', ts . "\n" . METHOD . "\n" . path_with_query . "\n" . admin_user . "\n" . body, secret)
```

- `path_with_query` — ровно то, что уходит в запросе, уже закодированное (как отдаёт `http_build_query`);
  `body` — сырое тело запроса, у GET — пустая строка.
- `ts` — Unix-секунды, окно ±60 с. Повтор той же подписи у PATCH/PUT/POST отклоняется (`replayed`); GET повторять можно.
- Только с этой машины, напрямую на `127.0.0.1:8787`. Через публичный адрес (nginx добавляет X-Forwarded-For и
  X-Real-IP) API отвечает 404.
- Секрет — `AV_ADMIN_SECRET` в .env AsoPlay. Предложение: генерирует панель и показывает один раз, как секрет
  клиента; владелец передаёт его в .env AsoPlay. Пока его нет — 503 `not_configured`.

```php
$ts = (string) time();
$sig = hash_hmac('sha256', $ts."\n".$method."\n".$pathWithQuery."\n".$adminId."\n".$body, $secret);
// заголовки: X-AsoPlay-Admin: "$ts.$sig", X-AsoPlay-Admin-User: $adminId, Content-Type: application/json
```

## Ответы

`{ok: true, data}` или `{ok: false, error: {code, message}}`. Коды: `not_found` 404, `not_configured` 503,
`bad_signature` / `expired` / `replayed` 401, `bad_admin_user` 400, `validation_failed` 422 (message — поле),
`no_sign_in_left` 422, `unknown_source` 422, `title_not_found` 404, `not_flapping` 409, + `episode_not_found` 404, +
`other_file` 409; неизвестный метод —
`not_found` 404 «Нет такого метода» или `method_not_allowed` 405, сбой AsoPlay — `internal_error` 500. message —
короткий, по-русски, без секретов (панель показывает его под своим текстом). Время во всех полях — Unix-секунды.
`fail_rate_24h` — доля от 0 до 1, null — за сутки запросов не было. AsoPlay отвечает быстрее 8 секунд (столько ждёт
панель): каталог MyAnimeList спрашивается не дольше 5 секунд, дальше — без названия, запрос досчитывается в фоне.

## Методы (что сверх задачи — помечено «+»)

- `GET /summary` → version (сборка сайта, например `20261030-admin1`), started_at, health {ok, sources: [{id, name,
  enabled, ok, fail_rate_24h, latency_ms, + requests_24h, + поля самопроверки}], + players, + our_side, + mode},
  users {total, active_1d, active_7d, active_30d, new_7d}, watch {episodes_1d, minutes_1d}, top_titles_7d [{mal_id,
  title, viewers, + hidden}], + online {users, tabs}, + reports_open, + skip. Люди и просмотры — вошедшие; «активен» —
  была открыта вкладка AsoPlay.
- + Свой поиск опенинга по звуку (`core/functions/skip_queue.py`, panel) — summary.skip: switch {mode, titles} (как в
  настройках), state — off, idle, running, paused (видео зрителей через прокси от 50 Мбит/с или load average больше 4),
  no_ffmpeg или busy_lock (очередь у другого процесса); stopped {cvh?, kodik?}
  — до какого времени источник ждёт после 403, 429 или трёх сбоев подряд (`ГГГГ-ММ-ДДTЧЧ:ММZ`, UTC) или "restart" —
  до перезапуска; done, dropped, failed — серий с запуска процесса; cut — поправок зрителей с запуска больше чем
  на 1 с туда, где край своего поиска срезал бы серию (начало позже, конец опенинга раньше); window {part: day |
  night, bytes, limit}, month {bytes, limit} — байты закачки, limit всегда null (пределов нет); queued — серий в
  очереди. Нет таблиц или базы — bytes и queued — null. Смену state AsoPlay шлёт кадром admin_changed {tab: "skip"}
  сразу, а пока state — running, — не чаще раза в минуту (числа); при off кадров нет.
- + Самопроверка плееров и источников (П18, `core/admin/health.py`):
  - health.players — все виды плеера: [{kind, state, reason, trial, since, held, stale_title, probe: {at, ok,
    titles: [{mal_id, title, result, status, ms}]}, viewers_15m: {attempts, failures, addresses_failed, window_from},
    history: [{at, state, reason, trial, mode}]}]. У Alloha probe — null: её не пробуем.
  - Каждый элемент health.sources — те же поля (без kind) и auto, gives_frames: false — страница источник не играет,
    автомат его не трогает.
  - state: on, off_auto или off_manual — выключено в панели (players_off или enabled = false), ручное сильнее, reason
    и since у него — null. reason у off_auto: probe_failed, viewers_failed или flapping («Выключен до решения
    человека»). trial — «Включён пробно»; held: "last" — «Последний работающий: не выключен»; stale_title — номер
    MAL тайтла пробы, который пора заменить, иначе null.
  - probe.ok: true — прошёл хоть один тайтл, false — не прошли оба, null — проба не разобрала ответ; цель ещё не
    пробовали — probe: null. history — последние 50 смен; mode в ней — observe или act в момент смены.
  - health.our_side — [{since, what: players | sources}]: группы со «Сбоем на нашей стороне» (автомат в них ничего
    не выключает), у каждой своё время; сбоя нет — []. health.mode — observe (features.selfcheck выключен: off_auto
    видно только здесь, сайт его не видит) или act.
  - Смены у автомата — состояние, отметки, наша сторона, но не каждая проба — AsoPlay шлёт кадрами admin_changed
    {tab: "players"} или {tab: "sources"} и {tab: "overview"}.
- + `POST /health/players/{kind}/reset`, `POST /health/sources/{id}/reset` — «Включить снова»: только у off_auto
  с reason flapping, иначе 409 `not_flapping` «Сброс нужен только после дребезга»; нет такого вида или источника —
  404 `not_found`. Цель включается пробно, автовыключения считаются с нуля. Ответ — вид, как в health.players, или id
  источника и его поля самопроверки. Журнал: health.reset, target player:kodik или source:yummy_anime, details {from}.
- `GET /reports?status=open|fixed|rejected&cursor=` → items [{id, mal_id, title, episode, dub, source, + source_name,
  + player (хост плеера), kind, + kind_title, text, user_id, created, + status, + note, + updated_by, + updated_at,
  + url}], next_cursor (id; null — конец), + counts {open, fixed, rejected}.
- `PATCH /reports/{id}` {status: open | fixed | rejected, note — до 1000 символов, можно пустую} → жалоба.
- Причины (kind, а подпись — kind_title в каждой жалобе): no_video «Видео не запускается», wrong_episode «Не та серия»,
  no_sound «Нет звука или он не совпадает с видео», bad_quality «Плохое качество», wrong_dub «Не та озвучка»,
  other «Другое». Публично — `GET /reports/kinds`. user_id — автор (жалуются только вошедшие); null — автора соцсеть
  стёрла насовсем (clients.md §18, §16): жалоба остаётся, панель показывает «—». Когда жалобы меняются — новая
  жалоба, новый текст повторной (та же открытая за сутки), стирание автора, — AsoPlay шлёт по соединению
  сервер–сервер кадр admin_changed {tab: "reports"}: панель перечитает раздел.
- `GET /titles?q=&cursor=` → без q: тайтлы, которых касались модераторы, свежие первыми (курсор — смещение);
  с q: по названию (кеш AsoPlay и MyAnimeList), по номеру MAL или по ссылке на страницу AsoPlay. Элемент:
  {mal_id, title, hidden, pinned, adult, note, updated_by, updated_at, + url}.
- `PUT /titles/{mal_id}` {hidden?, pinned?, adult?, note?} — можно все четыре сразу (так шлёт панель) или часть;
  сохраняется и пишется в журнал только изменившееся. Нет в MAL → 404 `title_not_found`.
- `POST /titles/{mal_id}/purge` → {mal_id, removed}: кеш карточки и серий из каталога, Shikimori и страница тайтла.
- `GET /settings` → notice {text, until|null}, features {comments, password_login, as_login, selfcheck}, sources [{id,
  + name, enabled, order}] — все источники плеера, + available {as_login, password_login, comments, selfcheck}: что
  можно включить (комментариев на AsoPlay пока нет). features.selfcheck — автомат самопроверки плееров и источников
  (П18): false (по умолчанию) — наблюдает, true — сам выключает и включает виды плеера и источники. + skip {mode,
  titles} — свой поиск опенинга по звуку: off (по умолчанию) — выключен, titles — только тайтлы из titles (номера
  MAL, до 200), all — все.
- `PUT /settings` {notice?, features?, sources?} — весь объект (так шлёт панель) или часть; сохраняется, видно на
  сайте и пишется в журнал только изменившееся. Оба входа выключить нельзя (`no_sign_in_left`); notice.text — до 500
  символов, until — Unix или null; sources — полный список, order с 1; источник не из списка → `unknown_source`;
  skip — весь объект {mode, titles}, номер тайтла меньше 1 → 422 `invalid_title`.
- `GET /audit?cursor=` → items [{+ id, user_id (администратор; 0 — сам AsoPlay), action, target, + details, at}],
  next_cursor. user_id 0 — только у skip.edges_dropped: пересчёт своего поиска увидел другую длину файла серии и
  снял края администратора; target `skip:{mal_id}.{episode}`, details {kind, dub, duration: {was, now}, op: [начало,
  конец] | null, ed: начало | null} — прежние края, чтобы ввести их заново по новому файлу.
  action — как их показывает панель: report.fixed | report.rejected | report.open, title.update, title.purge,
  settings.notice | settings.features | settings.sources | settings.skip, health.reset, + skip.edges, +
  skip.edges_dropped.
- + `GET /skip/titles/{mal_id}` → {mal_id, title, on, groups: [{kind, dub, episodes, admin}]} — края своего поиска
  опенинга: группы серий тайтла (вид плеера cvh | kodik, озвучка), сколько в группе серий со строкой краёв и из них с
  краем администратора; on — пускает ли тайтл выключатель skip (выключен — сайт краёв не отдаёт, записывать можно).
  title — из кеша страниц AsoPlay, нет его там — пустая строка. Номер MAL не 1…9 999 999 → 422.
- + `GET /skip/titles/{mal_id}/episodes?kind=&dub=&cursor=` → items [{episode, duration, op, op_from, ed, ed_from,
  searched, fixes, updated_at}], next_cursor — по 50 серий по возрастанию номера, курсор — номер последней серии
  страницы. Времена — секунды с одной цифрой: duration — длина файла, к которой привязаны края; op — [начало, конец] или
  null (у audio и people край пары бывает null, у admin — всегда оба); ed — начало эндинга или null; op_from / ed_from —
  audio | people | admin | null. Края audio — уже с запасом, как их видит зритель: начало опенинга +5 с (+1 с, если
  опенинг начинается в первые 10 с), конец −1 с, начало эндинга +5 с. Края people и admin — как их отметили: страница
  сама сужает опенинг на 1 с с обеих сторон, начало эндинга берёт как есть. searched — свой поиск серию смотрел (false —
  строку завела поправка зрителя); fixes — сколько поправок зрителей у серии. kind не cvh/kodik → 422 «Неверное поле:
  kind», dub пустой или длиннее 128 — «Неверное поле: dub».
- + `PUT /skip/titles/{mal_id}/episodes/{episode}` {kind, dub, duration, op_start, op_end, ed_start} — края
  администратора серии; все поля обязательны, null — края администратора нет (был — снимается и возвращается к краю
  своего поиска, поверх — к согласию зрителей). Опенинг — оба края или ни одного («Опенинг — оба края»), начало раньше
  конца и не дальше серии; начало эндинга — во второй половине серии («Начало эндинга — во второй половине серии»); края
  0…14 400 с, duration 60…14 400 с — иначе 422. duration — длина из списка: у строки другая (дальше секунды) → 409
  `other_file` «Файл серии сменился — откройте список заново»; строки нет → 404 `episode_not_found` «Свой поиск эту
  серию ещё не видел». Ответ — серия, как в списке, после записи. Края сменились — журнал skip.edges {kind, dub,
  duration, op?: {was, now}, ed?: {was, now}} (только изменившееся) и открытым плеерам серии кадр skips; ничего не
  поменялось — без журнала и кадров. Край администратора в нашем кадре главнее всего, и разметки Kodik тоже; над ним нет
  «Неточно?».
- + Кадр admin_changed {tab: "skip", id: mal_id} — края тайтла сменились без панели: двое зрителей сошлись на крае, или
  пересчёт своего поиска снял края администратора (другая длина файла серии). Свои записи панель сообщает своим вкладкам
  сама.
- Курсоры — строки из цифр (непрозрачные для панели); next_cursor: null — дальше нет.

## Что видит сайт

- hidden — тайтл пропадает из каталога, поиска, «Случайного» и карты сайта; страница остаётся с «Видео недоступно»
  (для поисковиков 451 и noindex), видео не ищется.
- pinned — первым в карусели главной с меткой «Рекомендуем».
- adult — метка «18+» и вопрос «Мне есть 18» перед видео (запоминается в браузере).
- Плашка, выключатели входа, порядок и включение источников — на открытых страницах сразу (живое соединение).
- Роли (admin — всё, chief_moderator и moderator — жалобы и тайтлы) проверяет панель.
