# AsoPlay

![Status](https://img.shields.io/badge/status-production--ready-22c55e)
![Backend](https://img.shields.io/badge/backend-FastAPI-009688)
![Frontend](https://img.shields.io/badge/frontend-vanilla%20JS-f7df1e)
![Database](https://img.shields.io/badge/database-MySQL%208-4479a1)
![License](https://img.shields.io/badge/license-proprietary-red)

**Язык:** Русский | [English](#english)

**AsoPlay** — сервис для просмотра аниме с каталогом тайтлов, поиском,
SEO-страницами, AsoPlayer, личными списками, прогрессом просмотра,
публичными профилями и интеграцией с AnimeSocial. Фронтенд написан на vanilla
JavaScript, бэкенд работает на Python/FastAPI, а пользовательские данные
хранятся в MySQL.

> Copyright © Чепела Даниэль Максимович (x0doit). Все права защищены.
> Репозиторий не является open source. Любое использование требует прямого
> письменного разрешения правообладателя.

---

## Содержание

- [Возможности](#возможности)
- [Дизайн-система EDDAS](#дизайн-система-eddas)
- [AsoPlayer и Shield](#asoplayer-и-shield)
- [Архитектура](#архитектура)
- [Стек](#стек)
- [Развертывание владельцем](#развертывание-владельцем)
- [Конфигурация](#конфигурация)
- [Модель данных](#модель-данных)
- [Безопасность](#безопасность)
- [Авторские права и лицензия](#авторские-права-и-лицензия)
- [English](#english)

---

## Возможности

- **Каталог MAL** через встроенную PHP-библиотеку Jikan 5. Публичный API
  Jikan не используется; AniList дополняет баннеры, Shikimori даёт русские названия.
- **Страницы тайтлов** `/anime/{mal_id}-{slug}/` с мета-тегами на стороне
  сервера, Open Graph, JSON-LD, canonical URL, sitemap и `<noscript>`
  fallback для просмотра без JavaScript.
- **AsoPlayer** с несколькими источниками, резервным поиском по доступным
  провайдерам, быстрыми скриншотами, фирменным контекстным меню и безопасной
  обработкой iframe `postMessage`.
- **AsoPlay Shield**: same-origin player proxy, request-level filtering,
  runtime AdGuard-backed правила, popup/navigation hardening и аккуратная
  работа с sandbox iframe.
- **Интеграция AnimeSocial**: авторизация через существующую MySQL-базу
  AnimeSocial и локальные HTTP-only сессии проекта.
- **Личный кабинет**: избранное, продолжить просмотр, списки, статусы,
  оценки, выбранные озвучки, настройки и приватность. Любимая озвучка из настроек (выбор с поиском среди всех
  озвучек, что встречались в плеере) включается сама, если на тайтле не выбрана другая; AniLibria, Dream Cast
  и Studio Band плеер сначала ищет в их собственных плеерах.
- **Друзья и «онлайн на AsoPlay»**: страница «Друзья» как в AnimeSocial — кто сейчас на
  AsoPlay и что смотрит, кто в сети в соцсети, кто когда был, поиск, заявки (принять, отклонить,
  отменить), «Возможные друзья», «Удалить из друзей», «Написать» (сообщение уходит в переписку
  соцсети) и колонка «Смотрят сейчас»; блок «Друзья» на странице тайтла; в самой соцсети друзья
  видят «онлайн на AsoPlay». Всё меняется сразу — по живому соединению вкладки с сервером и
  сервера с realtime соцсети — и настраивается в приватности.
- **Раздел «AsoPlay» в панели AnimeSocial**: администраторы соцсети управляют сайтом из её `/cpanel`.
  Кнопка «Не работает» в плеере отправляет жалобу — как на сайте соцсети, вместе с серией, озвучкой
  и источником — в очередь модераторов; открытая вкладка «Жалобы» обновляется сама. Тайтл можно
  скрыть по жалобе правообладателя (страница
  остаётся, видео нет, для поисковиков — 451), закрепить в карусели главной («Рекомендуем»),
  пометить 18+ (метка у тайтла, в карусели главной его нет), сбросить его кеш. Ещё — плашка-объявление
  на сайте, выключатели входа по почте и через AnimeSocial, включение и порядок источников видео,
  список хостов картинок, которые идут через прокси сайта (напрямую или через VPN-мост),
  «Обзор» (здоровье источников, люди, просмотры, топ недели, как идут картинки) и журнал действий.
  Правка из панели сразу видна на открытых страницах.
- **Автоматические статусы списков**: auto-watching, auto-completed и
  stale auto-dropped на основе реального прогресса просмотра.
- **Реальная логика просмотра**: прогресс фиксируется по событиям плеера, а не
  по времени нахождения на странице.
- **Публичные профили** со списками, которые учитывают настройки приватности,
  и графиком активности.
- **Прокси, health-state и кэш во время работы** для внешних API, источников
  видео, данных и изображений. Картинки каталога (постеры, баннеры, персонажи) идут с нашего адреса
  `/proxy/img`: сервер хранит каждую на диске, отдаёт с кешем браузера на год и заранее скачивает картинки
  известных тайтлов. Не вышло через сайт — один повтор напрямую.
- **Опциональный xray bridge (VLESS + Reality или Shadowsocks)** для окружений,
  где внешние anime API недоступны напрямую.
- **Интерфейс на дизайн-системе EDDAS**, общей с AnimeSocial: светлая и тёмная
  тема, телефон как приложение. Подробнее — в следующем разделе.

---

## Дизайн-система EDDAS

Фронтенд собран на EDDAS — дизайн-системе социальной сети AnimeSocial, чтобы оба
сервиса выглядели как одно семейство. Функциональность от этого не меняется.

- **Файлы системы** лежат в `design/EDDAS/`:
  - `css/tokens.css` — токены светлой и тёмной темы и подключение шрифтов;
  - `css/eddas.css` — компоненты `ed-*` (кнопки, поля, вкладки, чипы, меню, окна,
    пустые состояния);
  - `css/app.css` — каркас и общие примитивы: шапка, меню слева, нижняя панель и
    лист «Ещё» на телефоне, страница, формы, плитки, списки;
  - `css/fontawesome.css` и `fonts/fontawesome/` — Font Awesome Free 7.3.1 из
    npm-пакета `@fortawesome/fontawesome-free`;
  - `fonts/onest/` и `fonts/unbounded/` — шрифты Onest и Unbounded с лицензиями OFL.
- `tokens.css` и `eddas.css` скопированы из дизайн-системы AnimeSocial без
  изменений. `app.css` содержит только нужную AsoPlay часть каркаса соцсети.
  Файлы обновляются из того же источника; Font Awesome — только из npm.
- **Экраны AsoPlay** — в папках разделов `css/<раздел>/NN-тема.css`: `base` (каркас,
  постеры, пустые состояния), `catalog`, `title` (шапка, плеер, серии, сведения),
  `overlay` (окна, трейлер), `auth`, `account` (списки, настройки, друзья, профиль),
  `diary`, `embed` (внутри чужого фрейма), `devices` (планшет, телефон, телефон боком,
  сенсор и наведение), `social` (плашка, «Не работает», жалоба, колокольчик). Набор
  `site` в `assets.json` перечисляет файлы по порядку — это и есть порядок каскада;
  новый файл без строки там не подключится (сторож `theme_versions`). В стилях только
  токены `var(--…)`, без своих цветов, градиентов, свечений и стекла.
- **Ширина**: колонка контента до 1440px (в соцсети 1200), чтобы плеер рядом с меню и списком серий
  оставался крупным. Серии стоят справа от плеера на экранах от 1312px, на более узких — сеткой под ним.
- **Шрифты**: Onest везде, Unbounded — только логотип и hero на странице входа.
  Внешние CDN, Google Fonts и kit.fontawesome.com не используются: всё грузится с
  того же сервера.
- **Тема**: как в системе, светлая или тёмная. Переключатель есть в меню слева, в
  листе «Ещё», в меню профиля и в настройках. Выбор хранится в `localStorage` под
  ключом `as-theme`, как в AnimeSocial, и применяется до отрисовки, без вспышки.
- **Телефон**:
  - страница не масштабируется;
  - шапка закреплена;
  - страница не пружинит за краями;
  - навигация — нижняя панель и лист «Ещё»;
  - выбор озвучки и окна — листы снизу, которые смахиваются пальцем;
  - подборки на главной листаются вбок, карусель — свайпом;
  - постеры в каталоге и списках идут в две колонки;
  - если повернуть телефон боком, плеер вместе с выбором озвучки помещается в экран.
- **Ленты вбок** (сезоны, вкладки, график активности): с мышью видна тонкая полоса
  прокрутки, ленту можно крутить колесом и тянуть мышью; на сенсорных экранах она
  листается пальцем.
- **Профиль**: сверху активность с графиком, под ней списки и история действий в
  две колонки (на узком экране одна под другой).
- **Плеер**: AsoPlayer и обложка Kodik используют тёмную палитру EDDAS. Документ
  плеера не видит токены сайта, поэтому значения тёмной темы записаны в нём явно.

---

## AsoPlayer и Shield

AsoPlayer — это не отдельная библиотека, а прикладной player-слой проекта:
страница управляет выбором источника, прогрессом, автопереходом серий,
контекстным меню и пользовательскими действиями, а iframe-bridge отвечает за
безопасную связь с фактическим плеером.

Ключевые возможности:

- Контекстное меню по правому клику: `Сделать скриншот`,
  `Копировать ссылку на аниме`, `Открыть AnimeSocial`.
- Быстрые PNG-скриншоты текущего кадра с чистыми именами файлов:
  `AsoPlay-{mal_id}-ep{episode}-{hh}-{mm}-{ss}.png`.
- Отдельный Kodik skin в `design/EDDAS/player/kodik-skin.css` с акцентом тёмной
  темы EDDAS `#9db3cc`.
- Same-origin player proxy для iframe и media URL — только к хостам самих плееров
  (белый список) и только на публичные адреса; проксируемые документы идут с CSP sandbox.
- AsoPlay Shield для фильтрации рекламных URL, блокировки popup/navigation
  сценариев и защиты от шумных third-party scripts внутри sandbox.
- Отдельные служебные player-ресурсы: `/player/asoplay-shield.js`,
  `/player/kodik-skin.css`, `/player/frame`, `/player/proxy`,
  `/player/cvh-api/*`.

---

## Архитектура

```text
.
├── design/EDDAS/               тема EDDAS; наружу — только /design/EDDAS/{js,css,fonts,img}/… и наборы CSS
│   ├── index.html              оболочка SPA: каркас EDDAS (шапка, меню, нижняя панель), SSR placeholders и
│   │                           подстановки темы ({asset:…}, {modules:…}, {file:…}); файлом не отдаётся
│   ├── assets.json             манифест темы: набор CSS site по порядку каскада и вход JS
│   ├── manifest.webmanifest    манифест приложения, адрес /manifest.webmanifest
│   ├── js/
│   │   ├── app.js              вход: публичный router, каталог, тайтл, player
│   │   ├── account.js          auth UI, личные разделы, store, профили
│   │   ├── images.js           картинки чужих хостов: через /proxy/img, при ошибке — повтор напрямую
│   │   ├── navigation.js       каркас: лист «Ещё», поиск в шапке, тема, активный раздел
│   │   ├── profile-activity.js группировка дневника и календарь активности
│   │   ├── realtime.js         живое соединение вкладки с сервером (WebSocket /ws)
│   │   ├── site.js             решения панели AnimeSocial: плашка, скрытые и 18+ тайтлы, вход
│   │   └── trailer.js          окно трейлера
│   ├── css/                    tokens, eddas, app, fontawesome — дизайн-система EDDAS; папки разделов
│   │                           (base, catalog, title, overlay, auth, account, diary, embed, devices, social) —
│   │                           экраны AsoPlay по порядку каскада; chat/ — чат серии
│   ├── fonts/                  Onest, Unbounded, Font Awesome
│   ├── img/                    logo.png; icons/ — значки сайта (копии вне git)
│   ├── player/                 тексты кадров плеера: страница кадра, мост, ошибка, щит, скин Kodik; их читает
│   │                           core/modules/player, наружу они не отдаются
│   └── tests/                  проверки фронтенда (Node): читают модули из design/EDDAS/js
├── core/                       бэкенд, пакет Python: запуск python -m core
│   ├── __main__.py             запуск uvicorn (адрес и порт — AV_BIND_HOST, AV_BIND_PORT), журнал без людей
│   ├── core.py                 сборка FastAPI: CORS, жизненный цикл, связи слоёв, роутеры
│   ├── static.py               статика и оболочка SPA (mount — последним, после маршрутов API)
│   ├── api/http.py             ответы об ошибках: админ-API — в обёртке API v2 (register)
│   ├── requirements.txt        Python runtime dependencies
│   ├── api/tools/              запускаются руками: as_events_backfill.py — досылка событий соцсети задним числом
│   ├── api/sections/           разделы API сайта
│   │   ├── account/            /account/…: вход __init__.py подключает части в порядке маршрутов —
│   │   │                       favorites, history, progress, ratings, settings, import_storage
│   │   ├── lists/              /account/lists/…: entries (записи), progress_event (события плеера)
│   │   ├── sources/            /src/…: search.py (поиск, серии), media.py (озвучки, видео),
│   │   │                       names.py (имена озвучек для выбора любимой)
│   │   ├── activity.py         /account/activity: график и лента активности
│   │   ├── auth.py             /auth/login, logout, me, register, config: вход паролем и настройки соцсети
│   │   ├── catalog.py          /proxy/…, /shiki/…: Jikan, AniList, Shikimori
│   │   ├── images.py           /proxy/img: картинка из хранилища — nginx по X-Accel-Redirect или файлом; HEAD
│   │   ├── comments.py         /comments…: комментарии к тайтлам и чат серии через соцсеть
│   │   ├── friends.py          /account/friends…: друзья, заявки, «Возможные друзья», действия с дружбой
│   │   ├── health.py           /health, /sources, /source-health, /adblock/…: состояние сервера
│   │   ├── messages.py         /account/messages/{id}: «Написать» в переписку AnimeSocial
│   │   ├── profile.py          /profile/…: публичные данные профиля — сводка, активность, списки
│   │   ├── random.py           /random/watchable: случайный тайтл, который есть у источника
│   │   ├── realtime.py         WebSocket /ws: протокол кадров, проверка Origin, вход по cookie
│   │   ├── reports.py          /reports, /reports/kinds: жалоба «Не работает» из плеера
│   │   └── social_login.py     /auth/as/…: вход через AnimeSocial, «кто вошёл», переход на сайт соцсети
│   ├── admin/                  админ-API для раздела «AsoPlay» в /cpanel AnimeSocial (HMAC)
│   │   ├── router.py           вход: подключает части в порядке маршрутов
│   │   ├── auth.py             подпись, повторы, ошибки, обёртка ответов, страницы
│   │   └── reports.py, audit.py, settings.py, titles.py, images.py, summary.py   разделы панели
│   ├── modules/
│   │   ├── title_pages.py      /anime/{id}-{slug}/: страница тайтла, маршруты оболочки SPA
│   │   ├── title_render.py     HTML страницы тайтла: мета-теги, Open Graph, JSON-LD; общая оболочка и заглушка 404
│   │   ├── title_cache.py      кеш страниц тайтлов (aviev_title_pages): пишет только сервер из каталога,
│   │   │                       устаревшие обновляет в фоне; адрес страницы
│   │   ├── seo.py              /sitemap.xml и /robots.txt
│   │   ├── profile_pages.py    /@handle: страница профиля для поисковиков и превью ссылок (SSR)
│   │   └── player/             прокси плеера /player/…, Shield, мост в кадр: routes.py (маршруты), kodik.py
│   │                           (зеркала Kodik), fetch.py (запрос к источнику), cvh.py и hosts.py (CVH, Sibnet, VK),
│   │                           rewrite.py, rewrite_assets.py, frame.py, client.py, headers.py, urls.py, content.py,
│   │                           ads.py
│   ├── functions/
│   │   ├── social_login.py     вход через AnimeSocial: PKCE, сессия AsoPlay со связью с соцсетью, вход паролем
│   │   ├── sessions.py         сессии AsoPlay: создать, проверить, закрыть; cookie и текущий пользователь
│   │   ├── session_people.py   человек сессии из соцсети: память на сессию, один запрос /me на сессию
│   │   ├── session_me.py       запрос /me токеном сессии и что значит отказ: закрыть, пауза сессии, окно
│   │   ├── presence.py         присутствие на AsoPlay: вкладки и «смотрит»; presence_batch.py — пакет соцсети
│   │   ├── as_events.py        очередь событий просмотра для соцсети: серия, досмотр, оценка; as_events_sender.py —
│   │   │                       отправка кадром events по соединению сервер–сервер с подтверждением
│   │   ├── comments.py         комментарии в соцсети: объекты AsoPlay, вызовы токеном человека, кеш гостей
│   │   ├── friends.py          друзья из AnimeSocial: id с кешем, люди, статусы, вызовы соцсети от имени человека
│   │   ├── realtime.py         хаб живых соединений: вкладки, кадры, фон; realtime_presence.py — присутствие
│   │   │                       друзьям, realtime_social.py — события соцсети и состояние сервера,
│   │   │                       realtime_comments.py — события веток комментариев подписанным вкладкам
│   │   ├── site_settings.py    что решила панель: пометки тайтлов, плашка, функции, источники, хосты картинок,
│   │   │                       выключенные виды плееров
│   │   ├── theme.py            тема EDDAS: версии файлов по содержимому, наборы CSS, importmap, оболочка
│   │   ├── image_hosts.py      хосты /proxy/img: каталога и из панели, правило имени, проверка адреса
│   │   ├── image_upkeep.py     хранилище картинок: показы одной вставкой, удаление, сверх 20 ГиБ, кадр панели
│   │   ├── image_cleanup.py    суточная уборка, всегда: 90 дней без показов, файлы без строки, брошенные .tmp
│   │   ├── image_fill.py       наполнение заранее: тайтл целиком и отметка «наполнен», работник не падает
│   │   ├── image_queue.py      очередь тайтлов наполнения: один раз, по своему сроку, ночные — до 05:00
│   │   ├── image_pace.py       темп и паузы источников наполнения: хосты картинок, AniList, каталог
│   │   ├── image_schedule.py   когда наполнять: новые тайтлы сразу, остальное — ночью 00:30–05:00 UTC
│   │   ├── image_titles.py     что наполнять: тайтлы без отметки и без скрытых, баннеры AniList, персонажи
│   │   ├── public_suffix.py    общие суффиксы (Public Suffix List): ни их, ни их родителей нельзя внести в список панели
│   │   ├── video_reports.py    жалобы «Не работает»: причины, статусы, очистка текста — для раздела и панели
│   │   ├── lists.py            list/status/favorite domain и auto-rules; счётчики и записи публичного профиля
│   │   ├── lists_sweep.py      правило 30 дней по расписанию: раз в сутки, замок, догон после простоя
│   │   ├── erasures.py         стирание тех, кого соцсеть удалила насовсем: проход по её списку; erasure_rules.py —
│   │   │                       что стирать, erasure_schedule.py — когда (поводы соцсети и раз в сутки)
│   │   ├── progress.py         позиции в сериях, «досмотрено», пороги «Смотрю»
│   │   ├── watch_history.py    история «Смотрю» и авто-статус после «не смотрел»
│   │   ├── privacy.py          флаги приватности и их чтение
│   │   ├── watch_time.py       сколько посмотрели — для «Обзора» в панели
│   │   ├── activity.py         запись событий активности (contribution-график)
│   │   ├── activity_feed.py    лента событий и график по дням
│   │   ├── rate_limit.py       лимит попыток входа и IP посетителя за прокси
│   │   ├── source_health.py    source failure/cooldown state
│   │   ├── sources.py          источники видео: реестр, ключи найденного, вызов напрямую или через VPN-мост
│   │   ├── native_sources.py   свои источники (old.yummyani, animevost) в том же виде, что anicli-api
│   │   ├── source_filters.py   фильтры найденного: год, имена озвучек, неиграбельные и VK-плееры, реклама
│   │   ├── dub_names.py        реестр имён озвучек из /src/dubs для выбора любимой: вставка раз в минуту, до 5000
│   │   └── player_hosts.py     политика плееров: белый список хостов прокси, VK, неиграющие плееры
│   ├── classes/
│   │   ├── db.py               подключение к базе AnimeSocial: настройки, соединение, проверка для /health
│   │   ├── access_log.py       журнал входящих запросов без людей: строка запроса убрана, человек в пути — «…»
│   │   ├── accounts.py         люди соцсети через её API: открытый профиль по @handle без почты и логина
│   │   ├── as_api.py           клиент API v2 AnimeSocial
│   │   ├── as_sessions.py      сессии соцсети у сессий AsoPlay (токены, обновление, выход); включён ли вход
│   │   ├── as_tokens.py        токены сессий соцсети в aviev_as_sessions: шифрование, запись, чтение, удаление
│   │   ├── as_health.py        соцсеть на пути запроса страницы: окно «лежит» на общий сбой, проверка ключей
│   │   ├── as_realtime.py      соединение сервер–сервер с realtime AnimeSocial
│   │   ├── token_box.py        шифрование токенов соцсети в базе (AES-GCM)
│   │   ├── http.py             клиенты (напрямую и через VPN-мост), маршрут для хоста, темп запросов к MAL
│   │   ├── http_cache.py       запросы через кеш: повторы, один запрос на одинаковые, устаревший кеш
│   │   ├── disk_cache.py       записи кеша апстримов на диске: ключ, чтение, запись, удаление
│   │   ├── upstream_pause.py   паузы апстримов каталога после сбоев соединения и 429 (Retry-After)
│   │   ├── http_public.py      выход только на публичные адреса: сетевой слой клиентов прокси плеера и картинок
│   │   ├── http_bridge.py      выход через VPN-мост: имя — DoH по мосту, CONNECT ровно на проверенный адрес
│   │   ├── image_proxy.py      картинки /proxy/img: хранилище, одна закачка на адрес, пределы выборок
│   │   ├── image_fetch.py      картинка одним путём: перенаправления с проверкой, только картинки без сжатия
│   │   ├── image_store.py      хранилище картинок на диске: файл на адрес, тип по байтам, объём
│   │   ├── image_limits.py     места выборок картинок (всего, на посетителя, на хост) и пауза хоста после сбоев
│   │   ├── jikan/              каталог MAL: catalog.py (ответы Jikan, фильтры), pages.py (страницы MAL: кеш, лимит,
│   │   │                       очередь), params.py (проверка запроса), php_bridge.py (запуск PHP)
│   │   ├── jikan/php/          PHP-мост, Composer manifest и lockfile
│   │   ├── adblock/            блокировщик плеера: rules.py (разбор фильтров AdGuard), lists.py (загрузка списков), engine.py (проверка адреса)
│   │   ├── vpn/                VPN-мост: xray.py (конфиг и процесс xray), bridge.py (жизненный цикл, сторож)
│   │   ├── sources/animevost.py native AnimeVost source adapter
│   │   └── sources/oldyummy.py native old.yummyani source adapter
│   ├── config/
│   │   ├── env.py              корень проекта и загрузка .env при старте
│   │   ├── config.py           все настройки и переменные окружения в одном месте (через него и разделы)
│   │   ├── sections/           окружение по областям: social.py (связь с соцсетью), vpn.py, adblock.py
│   │   ├── animesocial.py      AnimeSocial URL/media configuration
│   │   ├── animesocial.json    public URL/media mapping для AnimeSocial
│   │   ├── db.php              формат DB-конфига AnimeSocial
│   │   ├── public_suffix_list.dat Public Suffix List от Mozilla (MPL-2.0, шапку не трогать); обновить — скачать
│   │   │                       https://publicsuffix.org/list/public_suffix_list.dat на его место, перезапустить
│   │   ├── server/             шаблон xray-конфига и unit systemd
│   │   └── cache/              рабочие файлы: HTTP-кеш, картинки, adblock, xray (вне git)
│   ├── tests/                  проверки ядра: раздел — test_{раздел}.py, большой — вход и папка частей;
│   │                           запуск run.py, как запускать и что нужно — README.md
│   └── migrations/
│       ├── 0000_schema.sql                       базовая схема aviev_*
│       ├── 2026-04-30_lists_privacy_activity.sql списки, приватность, активность, compatibility
│       ├── 2026-10-30_admin_panel.sql            жалобы, пометки тайтлов, настройки сайта, журнал, время просмотра
│       ├── 2026-10-30_as_sessions.sql            сессии входа через AnimeSocial
│       ├── 2026-10-30_presence.sql               настройки присутствия на AsoPlay
│       ├── 2026-10-31_task_runs.sql              отметки фоновых задач (правило 30 дней)
│       ├── 2026-11-02_as_events.sql              очередь событий просмотра для соцсети
│       └── 2026-11-02_title_pages_server.sql     кеш страниц тайтлов — только с сервера
├── tools/
│   ├── guard/                  сторожа рефакторинга: длины, импорты, docblock, контракт, ответы, стили (all.py)
│   └── qa/                     браузерный QA экранов: eddas-qa.cjs и сценарии в scenarios/
├── .env.example                шаблон environment variables
├── COPYRIGHT                   proprietary copyright notice
└── .gitignore                  ignored local/runtime artifacts
```

---

## Стек

- **Frontend:** HTML, CSS, vanilla JavaScript ES modules, дизайн-система EDDAS
  (как в AnimeSocial), шрифты Onest и Unbounded, Font Awesome Free 7.3.1 — локально.
- **Backend:** Python 3.11+, FastAPI, Uvicorn, httpx.
- **Database:** MySQL 8 / OpenServer-compatible AnimeSocial database.
- **Auth:** существующая users-таблица AnimeSocial + локальные `aviev_sessions`.
- **Metadata:** Jikan, AniList, Shikimori.
- **Embedded parser:** Jikan 5.0.0, PHP 8.4.4+ с DOM и mbstring.
- **Player layer:** same-origin iframe/media proxy, sandbox bridge,
  request-level ad filtering.
- **Network bridge:** optional xray (VLESS + Reality или Shadowsocks) через `.env`.

---

## Развертывание владельцем

Этот раздел предназначен только для владельца проекта или лиц, получивших
прямое письменное разрешение. Наличие инструкций по запуску не предоставляет
права использовать, копировать, разворачивать или публиковать проект.

Установить Python dependencies:

```bash
pip install -r core/requirements.txt
```

Установить зафиксированные зависимости встроенного парсера:

```bash
composer --working-dir=core/classes/jikan/php install --no-dev --no-scripts --no-plugins --optimize-autoloader
```

Используйте актуальную исправленную версию PHP 8.4/8.5. На Windows бэкенд
находит PHP в OSPanel, на Linux использует `php` из PATH. Другой путь можно
задать через `AV_JIKAN_PHP` в `.env`. Отдельный PHP-сайт, Jikan REST, Docker,
MongoDB и поисковый сервер не нужны. Бэкенд получает HTML MyAnimeList,
а библиотека Jikan разбирает его в дочернем CLI-процессе без сетевого доступа.
Результаты кэшируются; одинаковые запросы объединяются, новые запросы к MAL
ограничены одним в секунду на процесс AsoPlay. Доступ к MAL всё ещё необходим:
это встроенный парсер, а не локальная копия всей базы MAL. `/health` показывает
версию и готовность движка в поле `catalog`; это не гарантия доступности MAL.

Создать runtime configuration:

```bash
copy .env.example .env
```

Применить database schema строго по порядку:

```bash
mysql -u root AnimeSocial < core/migrations/0000_schema.sql
mysql -u root AnimeSocial < core/migrations/2026-04-30_lists_privacy_activity.sql
mysql -u root AnimeSocial < core/migrations/2026-10-30_admin_panel.sql
mysql -u root AnimeSocial < core/migrations/2026-10-30_as_sessions.sql
mysql -u root AnimeSocial < core/migrations/2026-10-30_presence.sql
mysql -u root AnimeSocial < core/migrations/2026-10-31_task_runs.sql
mysql -u root AnimeSocial < core/migrations/2026-11-02_as_events.sql
mysql -u root AnimeSocial < core/migrations/2026-11-02_title_pages_server.sql
mysql -u root AnimeSocial < core/migrations/2026-11-05_progress_last_seconds.sql
mysql -u root AnimeSocial < core/migrations/2026-11-10_dub_names.sql
mysql -u root AnimeSocial < core/migrations/2026-11-16_image_store.sql
mysql -u root AnimeSocial < core/migrations/2026-11-24_erasures.sql
```

Запустить приложение:

```bash
python -B -m core
```

Локальный адрес по умолчанию:

```text
http://127.0.0.1:8787
```

Приложение слушает только 127.0.0.1; наружу его отдаёт обратный прокси (nginx, на проде — aaPanel). Он ставит
`X-Real-IP` сам и работает с AsoPlay только без своего кеша. aaPanel включает `proxy_cache cache_one` для всех
сайтов в своём `proxy.conf`, а с кешем nginx не передаёт приложению `Range`: большой MP4 из VK не перематывается,
серия не доигрывает до конца, и автопереключение серий не срабатывает. Кеш выключается для сайта отдельным
файлом, который aaPanel не перезаписывает при правке сайта:

```nginx
# /www/server/panel/vhost/nginx/extension/<сайт>/asoplay.conf
proxy_cache off;
proxy_buffering off;

# Хранилище картинок /proxy/img (AV_IMG_ACCEL=1): приложение находит файл, байты отдаёт nginx. Кеш на год — только
# на удачный ответ (без always): 404 удалённого файла браузер не запомнит; CSP и nosniff — на любой
location ^~ /_asoplay_img/ {
    internal;
    alias /www/asoplay-img/;
    add_header Cache-Control "public, max-age=31536000, immutable";
    add_header Content-Security-Policy "sandbox; default-src 'none'; style-src 'unsafe-inline'" always;
    add_header X-Content-Type-Options nosniff always;
}
```

Кеш в настройках обратного прокси aaPanel не включайте: он кеширует всё подряд, не глядя на `Set-Cookie`
и `Cache-Control`. После правки nginx и после каждой выкатки — проверка против сайта:
`SITE=https://<сайт> node tools/qa/eddas-qa.cjs autonext`.

Health endpoint:

```text
GET /health
```

Ожидаемый ответ:

```json
{
  "ok": true,
  "sources": ["..."],
  "vpn": true,
  "db": {
    "ok": true,
    "aviev_schema_present": true
  },
  "adblock": {
    "enabled": true,
    "ready": true
  },
  "source_health": {
    "...": {
      "available": true
    }
  }
}
```

---

## Конфигурация

Backend читает runtime settings из `.env`, `core/config/db.php` и
`core/config/animesocial.json`; все переменные собраны в `core/config/config.py` (связь с соцсетью, VPN-мост и
блокировка рекламы — в `core/config/sections/`, их берут через него же).

Основные группы переменных:

- `AV_BIND_HOST`, `AV_BIND_PORT` — адрес FastAPI.
- `AV_LOG_HTTP` — `1` возвращает в журнал строки «HTTP Request» исходящих запросов (httpx), только для отладки: в их
  адресах — id людей у соцсети, адреса посетителей и подписи ссылок плеера. По умолчанию их нет.
- `AV_SITE_URL`, `AV_SITE_NAME` — canonical SEO URLs и имя сайта.
- `AV_ALLOWED_ORIGINS` — CORS origins для development/production.
- `AV_DB_*` — optional DB overrides.
- `AV_COOKIE_SECURE`, `AV_COOKIE_SAMESITE`, `AV_SESSION_TTL_DAYS` — session
  cookie behavior.
- `AV_ANIMESOCIAL_SITE_URL` — public host override для AnimeSocial.
- `AV_AS_CLIENT_ID`, `AV_AS_CLIENT_SECRET` — ключи клиента AsoPlay в AnimeSocial
  («Панель → Система → Сайты-клиенты»); уходят в каждом запросе к API вместе с адресом и
  браузером человека.
- `AV_AS_LOGIN`, `AV_TOKEN_KEY` — вход через AnimeSocial: включатель и ключ шифрования
  токенов соцсети (32 байта в base64). `AV_AS_API_URL`, `AV_AS_REDIRECT_URI` — адреса
  API и возврата, если они не выводятся из адреса соцсети и текущего запроса. `AV_AS_ORIGINS` —
  дополнительные адреса сайта соцсети, которым `/auth/as/whoami` отвечает с cookie.
- `AV_AS_CA` — каким сертификатам доверять в запросах к соцсети: путь к файлу CA или
  `system` — хранилище системы (локальный движок в OSPanel с самоподписанным
  сертификатом). Пусто — набор certifi.
- `AV_ADMIN_SECRET` — общий секрет подписи запросов раздела «AsoPlay» панели AnimeSocial
  (тот же, что в настройках раздела у соцсети). Панель ходит на `127.0.0.1:8787/api/admin/…` с этой
  же машины; через публичный прокси API не отвечает. Пусто — API выключен.
- `AV_LISTS_SWEEP_AT` — когда идёт правило 30 дней: время UTC «ЧЧ:ММ», по умолчанию 04:00; не «ЧЧ:ММ» —
  ошибка в журнал и 04:00, `off` — не по расписанию. Проход раз в сутки переносит auto-«Смотрю» без
  просмотра этого тайтла 30 дней в «Брошено»; после простоя сервера пропущенный проход идёт сразу при старте.
- `AV_ADBLOCK_ENABLED`, `AV_ADBLOCK_FILTER_URLS`, `AV_ADBLOCK_CACHE_TTL` — player Shield filtering behavior:
  фильтр, свои списки и срок их кеша в секундах (по умолчанию сутки, не меньше часа). Списки обновляются без
  перезапуска, к ближайшему истечению кеша; список, который не скачался, берётся из старого кеша и скачивается
  снова через 15 минут.
- `AV_ADBLOCK_REGEX_LIMIT`, `AV_ADBLOCK_SNIPPET_LIMIT` — parser safety limits
  для runtime filters.
- `AV_IMG_DIR`, `AV_IMG_ACCEL`, `AV_IMG_FILL` — хранилище картинок `/proxy/img`: папка (на проде — вне папки
  сайта, иначе `core/config/cache/img-store`), отдача файла nginx по `X-Accel-Redirect` (`1`; нужна внутренняя
  location `/_asoplay_img/`) и наполнение заранее (`1`; без него картинка скачивается при первом показе).
- `AV_PLAYER_PROXY_MAX_TEXT_REWRITE` — лимит размера текстовых player-ресурсов
  для rewriting.
- `AV_VPN_ENABLED` — `0` временно отключает xray bridge, не стирая параметры
  сервера.
- `AV_VPN_SCOPE` — кому bridge: `all` (по умолчанию) — запасной путь для всех
  запросов наверх и источников видео; `images` — только картинки хостов, которым
  панель велела идти через мост (via vpn), остальное ходит только напрямую.
- `AV_VPN_URL` — ссылка `vless://` (VLESS + Reality) для xray bridge. Запросы
  идут напрямую; через bridge повторяется только запрос к хосту, недоступному
  напрямую, и такой хост 10 минут ходит через bridge первым. Плееры всегда идут
  напрямую.
- `SS_ADDRESS`, `SS_PORT`, `SS_METHOD`, `SS_PASSWORD` — Shadowsocks для старых
  серверов; используются, только если `AV_VPN_URL` не задан.
- `AV_VPN_CONFIG` — путь к полному конфигу xray вместо шаблона; используется,
  только если не заданы ни `AV_VPN_URL`, ни Shadowsocks. Входам со sniffing
  AsoPlay всегда ставит `routeOnly`: имя из TLS только выбирает маршрут, а
  назначение остаётся проверенным IP. `routing.domainStrategy` остаётся вашим:
  при `IPIfNonMatch` xray разрешает это имя своим DNS, и запрос может уйти мимо
  VPN. Это утечка имени, а не выход во внутреннюю сеть; чтобы её не было,
  ставьте `AsIs`, как в шаблоне. Картинки идут только через xray, запущенный
  самим AsoPlay: чужой xray на том же порту для них не используется.

Production secrets должны храниться только на сервере. Нельзя коммитить реальные
пароли, токены, proxy credentials, session data или приватные ключи.

---

## Модель данных

Проект создает и использует только таблицы с префиксом `aviev_`. Существующие
таблицы AnimeSocial остаются источником identity и login credentials.

Вход по паролю защищён от перебора теми же лимитами, что и вход на сайте AnimeSocial:
не больше 20 неудачных попыток с одного адреса и 8 на один логин за 15 минут, дальше
ответ 429 с `Retry-After`. Адрес посетителя берётся из `X-Real-IP`, который выставляет
nginx перед AsoPlay; заголовкам прокси сервер верит только у запросов с 127.0.0.1.

Вход через AnimeSocial (`core/functions/social_login.py`) — OAuth 2.0 + PKCE поверх API v2 соцсети:
кнопка ведёт на `/auth/as/start`, соцсеть спрашивает «Войти в AsoPlay?» и возвращает код
на `/auth/as/callback`, AsoPlay меняет его на токены и открывает свою сессию. Сессия
устройства соцсети хранится в `aviev_as_sessions` с зашифрованными токенами и
завершается при выходе из AsoPlay; вход на самом сайте соцсети при этом остаётся.
Кто вошёл в соцсеть в этом браузере, страница узнаёт у соцсети (`/api/v2/auth/web/session`):
такому человеку страница входа показывает кнопку «Продолжить как Имя Фамилия» и под ней
«Войти через почту», остальным — сразу форму почты, а гостю на любой странице — карточку
«Имя Фамилия, это вы?». Обратно сайт соцсети спрашивает AsoPlay через `/auth/as/whoami` и
входит под тем же аккаунтом через `/auth/as/to-social`. Функция включается `AV_AS_LOGIN=1`, когда задан
`AV_TOKEN_KEY`, установлен пакет `cryptography`, а движок соцсети разрешил адрес возврата.
Форма почты с включённой соцсетью тоже входит через неё (`POST /auth/login` с ключами клиента):
пароль проверяет соцсеть, вход — только по почте, как на её сайте, и у человека появляется та же
сессия AsoPlay в соцсети, что после кнопки. Без ключей клиента форма сверяет пароль по таблице
соцсети и пускает по логину или почте. Кто уже вошёл по почте раньше, тем же входом через соцсеть
связывает с ней свою сессию; если в соцсети открыт другой аккаунт, вход отклоняется, а не
подменяет человека.

Живое соединение (`core/functions/realtime.py`, `design/EDDAS/js/realtime.js`). Каждая вкладка держит WebSocket `/ws`
со страниц самого AsoPlay (Origin проверяется): сообщает, на экране ли она и что играет в плеере, —
только когда это меняется; сервер присылает состояние (источники, VPN — раньше вкладки спрашивали
`/health` раз в 30 секунд) и события друзей. Обрыв замечают ping-кадры WebSocket, вкладка
переподключается сама.

Присутствие и друзья (`core/functions/presence.py`). Человек на AsoPlay, пока хоть одна его вкладка открыта
и на экране, и ещё 30 секунд после — перезагрузка не мигает «вышел». Друзьям, которые сейчас на
сайте, событие уходит сразу. Соцсети сервер сообщает присутствие по постоянному соединению
сервер–сервер (`core/classes/as_realtime.py`): при подключении — снимок, дальше — каждое изменение; обратно
приходят события его людей: друг зашёл в соцсеть или вышел, изменилась дружба, страницу заблокировали.
Пока соединения нет, работает запасной пакет `POST /clients/presence` раз в минуту. Друзья видят в
соцсети «онлайн на AsoPlay» и «смотрит «…»». Соцсеть принимает отметку у тех, у кого есть сессия AsoPlay в ней, а ссылку «смотрит» —
только на адресе сайта клиента из панели соцсети. Страница `/my/friends` берёт друзей из соцсети
(`GET /users/{id}/friends/ids` и `GET /users?ids=` по токену сессии соцсети), а кто на AsoPlay и что
смотрит — у этого сервера; блок «Друзья» на странице тайтла добавляет, у кого тайтл в списках. В
`aviev_privacy` две настройки: `hide_presence` никому не показывает, что человек здесь,
`show_watching` (по умолчанию выключено) показывает друзьям, что он смотрит; скрытые списки в блок не
попадают.

Стирание (`core/functions/erasures.py`). Через двенадцать месяцев после того, как человек удалил аккаунт, AnimeSocial
стирает его насовсем и отдаёт в списке `GET /clients/erasures`. Тогда AsoPlay стирает, что хранит о нём: списки,
оценки, историю, прогресс, избранное, озвучки, настройки, приватность, активность, отметки импорта, очередь событий
и сессии. Жалобы остаются без автора (`user_id` NULL; панель показывает «—» и получает `admin_changed` о жалобах).
Журнал модераторов и их подписи не трогаются. Решения — в `core/functions/erasure_rules.py`.
- Человек стирается, только когда соцсеть отдаёт его заглушкой стёртого (`deactivated: "deleted"`, `deleted` не
  `true`; §18). Сверка — одна на страницу списка, `GET /users?ids=`. Соцсеть его ещё отдаёт, не назвала, не отвечает
  или запись испорчена — проход встаёт, курсор не двигается.
- На человека — одна транзакция вместе с курсором в `aviev_cursors`. Сбой базы откатывает этого человека и
  останавливает проход. Курсор только растёт, повтор безвреден.
- Проходы по курсору — при каждом подключении к realtime соцсети и по её сигналу `account_erased`
  (`core/functions/erasure_schedule.py`), по одному. Раз в сутки в 04:30 UTC полный проход заново идёт по всему
  списку и курсор не трогает. В журнале — числа и id записей стирания, не люди.
- Открытые вкладки стёртого закрываются после commit; через несколько секунд те же строки стираются ещё раз.
- `tools/guard/erasure_tables.py` падает, если у таблицы `aviev_*` или столбца человека в миграциях нет решения
  (стереть, оставить без автора, не трогать) или их два.

События просмотра (`core/functions/as_events.py`) засчитывают задания компендиума и достижения соцсети: серия,
впервые досмотренная в плеере, досмотр тайтла и оценка. Досмотр — первый досмотр последней серии по каталогу
сервера (`core/functions/title_completion.py`: тайтл вышел целиком, номер серии равен числу серий), что бы ни
стояло в списках; тайтла ещё нет в кеше страниц — засчитается после его загрузки. Ручное «Просмотрено» и импорт
событий не дают. Событие пишется в `aviev_as_events` той же транзакцией, что и само действие, — только у тех, у
кого есть живая сессия соцсети, — и уходит кадром `events` по тому же соединению сервер–сервер
(`core/functions/as_events_sender.py`). Из очереди его удаляет только ответ `events_ok`; при сбое или обрыве оно
уходит снова, а повтор соцсеть дважды не засчитывает. Старше 8 суток соцсеть событие не засчитает. Прошлые
действия досылает команда (без `--apply` она только считает):

```bash
python -m core.api.tools.as_events_backfill --since 2026-10-30 --apply
```

Основные таблицы проекта:

- `aviev_sessions` — HTTP-only login sessions.
- `aviev_user_lists` — canonical title status + favorite flag.
- `aviev_watch_history` — continue-watching feed.
- `aviev_episode_progress` — per-episode progress.
- `aviev_title_ratings` — personal ratings.
- `aviev_dub_prefs` — preferred dubbing per title.
- `aviev_dub_names` — dub names the player has met, to pick a favourite from (up to 5000; the rarest go).
- `aviev_account_settings` — account toggles and the favourite dub.
- `aviev_privacy` — public profile privacy controls and presence on AsoPlay.
- `aviev_as_sessions` — AnimeSocial device sessions behind sign-in with AnimeSocial.
- `aviev_activity` — contribution/activity graph events.
- `aviev_title_pages` — canonical SEO title-page cache.
- `aviev_import_marks` — one-time localStorage import markers.
- `aviev_task_runs` — the last run of each background task (the 30-day rule).
- `aviev_as_events` — watch events for AnimeSocial, kept until it confirms them.

`aviev_activity` использует unique deduplication index:

```sql
UNIQUE KEY uq_act_dedup (user_id, day, kind, mal_id, meta(64))
```

---

## Безопасность

- Сессионные токены хранятся на сервере и передаются через HTTP-only cookies.
- Личные API-методы доступны только при активной авторизованной сессии.
- Публичные профили отдают данные с учетом настроек приватности пользователя.
- Плеер принимает iframe `postMessage` только от ожидаемого окна источника.
- AsoPlayer использует явные bridge-сообщения для скриншотов, контекстного меню
  и закрытия меню при кликах внутри sandbox iframe.
- AsoPlay Shield проксирует player-ресурсы через same-origin слой, фильтрует
  рекламные URL и блокирует popup/top-navigation сценарии.
- Прокси ограничены конкретными сценариями для API и media-файлов.
- `/proxy/img` берёт картинки только с хостов каталога и из списка панели и только с публичных адресов: через
  VPN-мост имя разрешается DoH по самому мосту, и мост подключается ровно к проверенному адресу. Каждое
  перенаправление проверяется, с https на http — отказ. Отдаются только JPEG, PNG, GIF, WebP и AVIF без сжатия,
  до 8 МБ — с `Content-Security-Policy: sandbox` и `X-Content-Type-Options: nosniff`; тип — по самим байтам,
  не растровое не хранится. Промахи хранилища ограничены на посетителя, выборки наверх — по числу сразу,
  хранилище — по объёму (20 ГиБ) и сроку (90 дней без показа).
- `robots.txt` закрывает внутренние account/auth/proxy/source endpoints.

---

## Авторские права и лицензия

Этот репозиторий **не является open source**.

Copyright © Чепела Даниэль Максимович (x0doit). Все права защищены.

Никакая лицензия третьим лицам не предоставляется. Без прямого письменного
разрешения правообладателя запрещено использовать, копировать, скачивать,
зеркалировать, изменять, запускать, разворачивать, хостить, распространять,
сублицензировать, перепродавать, публиковать, переупаковывать, использовать для
обучения моделей, включать в datasets или создавать производные работы на основе
этого репозитория или любой его части.

Полный proprietary notice: [`COPYRIGHT`](./COPYRIGHT).

Запросы по лицензированию: <https://crazydev.pro/>

---

<a id="english"></a>

# AsoPlay

**Language:** [Русский](#asoplay) | English

**AsoPlay** is an anime viewing service with a searchable title catalog,
SEO-ready title pages, AsoPlayer, personal lists, watch progress, public
profiles and AnimeSocial integration. The frontend is written in vanilla
JavaScript, the backend runs on Python/FastAPI, and user data is stored in MySQL.

> Copyright © Chepela Daniel Maximovich (x0doit). All rights reserved.
> This repository is not open source. Any use requires direct written permission
> from the copyright owner.

---

## Contents

- [Features](#features)
- [EDDAS Design System](#eddas-design-system)
- [AsoPlayer and Shield](#asoplayer-and-shield)
- [Architecture](#architecture)
- [Stack](#stack)
- [Owner Deployment](#owner-deployment)
- [Configuration](#configuration)
- [Data Model](#data-model)
- [Security](#security)
- [Copyright and License](#copyright-and-license)

---

## Features

- **MAL catalog** through the embedded Jikan 5 PHP library, without the public
  Jikan API. AniList supplies banners; Shikimori supplies Russian titles.
- **Title pages** at `/anime/{mal_id}-{slug}/` with server-rendered
  metadata, Open Graph tags, JSON-LD, canonical URLs, sitemap support and
  `<noscript>` fallbacks.
- **AsoPlayer** with multiple sources, fallback search across supported video
  providers, quick screenshots, branded context menu and safe iframe
  `postMessage` handling.
- **AsoPlay Shield:** same-origin player proxy, request-level filtering,
  runtime AdGuard-backed rules, popup/navigation hardening and careful sandbox
  iframe handling.
- **AnimeSocial authentication bridge** using the existing AnimeSocial MySQL
  account database with project-local HTTP-only sessions.
- **Personal library** with favorites, continue watching, statuses, ratings,
  dub preferences, settings and privacy controls. A favourite dub from the settings (picked with a search among
  every dub the player has met) plays by itself unless the title has another one chosen; for AniLibria, Dream
  Cast and Studio Band the player looks in their own players first.
- **Friends and «онлайн на AsoPlay»**: a friends page laid out like AnimeSocial's, showing who is
  on AsoPlay now and what they watch, who is online on the social network and when others were
  last seen, with a search, friend requests (accept, decline, cancel), «Возможные друзья»,
  «Удалить из друзей», «Написать» (the message goes to the social network dialog) and a
  «Смотрят сейчас» column; a «Друзья» block on title pages; on the social network itself friends
  see «онлайн на AsoPlay». Everything updates at once — over the tab's live connection to the server
  and the server's link to the social network's realtime — and follows the privacy settings.
- **The «AsoPlay» section in the AnimeSocial panel**: social network admins run the site from its
  `/cpanel`. The player's «Не работает» button files a report — like reports on the social network,
  with the episode, dub and source — into the moderators' queue; an open «Жалобы» tab refreshes by
  itself. A title can be hidden after a
  copyright complaint (the page stays, the video goes, search engines get 451), pinned to the home
  carousel («Рекомендуем»), marked 18+ (a label on the title, kept out of the home carousel), and
  have its cache reset. There is also a site notice, switches for mail sign-in and sign-in with
  AnimeSocial, enabling and ordering video sources, the list of image hosts that go through the site's
  proxy (directly or through the VPN bridge), an overview (source health, people, watching, the week's
  top, how images get through) and an audit log. A change in the panel shows on open pages at once.
- **Automatic list statuses** driven by real watch progress: auto-watching,
  auto-completed and stale auto-dropped states.
- **Real watch-progress logic** driven by player events instead of wall-clock
  time spent on the page.
- **Public profiles** with lists that respect privacy settings and activity
  graph rendering.
- **Runtime proxy, health state and cache** for external APIs, video sources,
  data and media images. Catalog images (posters, banners, characters) come from our address, `/proxy/img`:
  the server keeps each one on disk, serves it with a one-year browser cache and downloads the known titles'
  images in advance. If that fails, the browser tries the image directly once.
- **Optional xray bridge (VLESS + Reality or Shadowsocks)** for environments
  where upstream anime metadata APIs are blocked.
- **EDDAS interface** shared with AnimeSocial: light and dark themes, and a phone
  layout that behaves like an app. See the next section.

---

## EDDAS Design System

The frontend is built on EDDAS, the design system of the AnimeSocial social
network, so both services look like one family. The functionality is unchanged.

- **System files** live in `design/EDDAS/`:
  - `css/tokens.css` holds the light and dark theme tokens and the font faces;
  - `css/eddas.css` holds the `ed-*` components (buttons, fields, tabs, chips,
    menus, dialogs, empty states);
  - `css/app.css` holds the shell and shared primitives: header, side menu, phone
    tab bar and "Ещё" sheet, page layout, forms, tiles, lists;
  - `css/fontawesome.css` and `fonts/fontawesome/` hold Font Awesome Free 7.3.1
    from the npm package `@fortawesome/fontawesome-free`;
  - `fonts/onest/` and `fonts/unbounded/` hold the Onest and Unbounded fonts with
    their OFL licenses.
- `tokens.css` and `eddas.css` are unmodified copies from the AnimeSocial design
  system. `app.css` keeps only the part of the AnimeSocial shell that AsoPlay
  needs. Update them from the same source; update Font Awesome only from npm.
- **`css/styles.css`** covers only AsoPlay screens: posters, carousel, catalog, title
  page, player, episodes, sign-in, lists, settings and profile. It uses `var(--…)`
  tokens only, with no own colors, gradients, glows or glass.
- **Width:** the content column is up to 1440px (AnimeSocial uses 1200), so the
  player stays large next to the side menu and the episode list. Episodes sit beside
  the player from 1312px and become a grid under it on narrower screens.
- **Fonts:** Onest everywhere, Unbounded only for the wordmark and the sign-in
  hero. No external CDN, Google Fonts or kit.fontawesome.com: everything is served
  by the same server.
- **Theme:** system, light or dark. The switch is in the side menu, the "Ещё"
  sheet, the profile menu and the settings. The choice is stored in `localStorage`
  under `as-theme`, as in AnimeSocial, and is applied before the first paint.
- **Phone:**
  - the page does not zoom;
  - the header stays fixed;
  - the page does not bounce at its edges;
  - navigation uses the bottom tab bar and the "Ещё" sheet;
  - the dub picker and dialogs open as bottom sheets that can be swiped away;
  - home rows scroll sideways and the carousel turns with a swipe;
  - posters in the catalog and lists sit in two columns;
  - with the phone on its side, the player and the dub picker fit on the screen.
- **Sideways strips** (seasons, tabs, the activity graph): a mouse user sees a thin
  scrollbar and can scroll with the wheel or drag the strip; touch screens scroll
  them with a finger.
- **Profile:** activity with the graph on top, then the lists and the action
  history in two columns (stacked on narrow screens).
- **Player:** AsoPlayer and the Kodik skin use the EDDAS dark palette. The player
  document cannot see the site tokens, so the dark-theme values are written in it
  explicitly.

---

## AsoPlayer and Shield

AsoPlayer is not a standalone library; it is the application-level player layer
inside AsoPlay. The page owns source selection, progress, auto-next behavior,
context-menu actions and user workflows, while the iframe bridge handles safe
communication with the actual embedded player.

Key capabilities:

- Right-click context menu: `Сделать скриншот`, `Копировать ссылку на аниме`,
  `Открыть AnimeSocial`.
- Quick PNG screenshots of the current frame with clean filenames:
  `AsoPlay-{mal_id}-ep{episode}-{hh}-{mm}-{ss}.png`.
- Dedicated Kodik skin in `design/EDDAS/player/kodik-skin.css` with the EDDAS
  dark-theme accent `#9db3cc`.
- Same-origin player proxy for iframe and media URLs — only to the players' own hosts
  (a list) and only to public addresses; proxied documents carry a CSP sandbox.
- AsoPlay Shield for filtering ad URLs, blocking popup/navigation flows and
  reducing noisy third-party behavior inside sandboxed players.
- Dedicated internal player resources: `/player/asoplay-shield.js`,
  `/player/kodik-skin.css`, `/player/frame`, `/player/proxy`,
  `/player/cvh-api/*`.

---

## Architecture

```text
.
├── design/EDDAS/               the EDDAS theme; only /design/EDDAS/{js,css,fonts,img}/… and CSS bundles are served
│   ├── index.html              SPA shell: the EDDAS frame (header, menu, tab bar), SSR placeholders and theme
│   │                           substitutions ({asset:…}, {modules:…}, {file:…}); not served as a file
│   ├── assets.json             theme manifest: the site CSS bundle in cascade order and the JS entry
│   ├── manifest.webmanifest    app manifest, served at /manifest.webmanifest
│   ├── js/
│   │   ├── app.js              entry: public router, catalog, title page, player
│   │   ├── account.js          auth UI, personal sections, store, profiles
│   │   ├── images.js           images from other hosts: through /proxy/img, retried directly on an error
│   │   ├── navigation.js       shell: "Ещё" sheet, header search, theme, active section
│   │   ├── profile-activity.js diary grouping and activity calendar
│   │   ├── realtime.js         the tab's live connection to the server (WebSocket /ws)
│   │   ├── site.js             AnimeSocial panel decisions: notice, hidden and 18+ titles, sign-in
│   │   └── trailer.js          trailer dialog
│   ├── css/                    tokens, eddas, app, fontawesome — the EDDAS design system; styles.css — AsoPlay
│   │                           screens; chat/ — the episode chat
│   ├── fonts/                  Onest, Unbounded, Font Awesome
│   ├── img/                    logo.png; icons/ — site icons (copies outside git)
│   ├── player/                 player frame texts: the frame page, the bridge, the error page, the shield, the
│   │                           Kodik skin; core/modules/player reads them, they are not served directly
│   └── tests/                  frontend checks (Node): they read the modules from design/EDDAS/js
├── core/                       backend, a Python package: started with python -m core
│   ├── __main__.py             uvicorn start (address and port: AV_BIND_HOST, AV_BIND_PORT), a log without people
│   ├── core.py                 FastAPI wiring: CORS, lifecycle, layer links, routers
│   ├── static.py               statics and the SPA shell (mount — last, after the API routes)
│   ├── api/http.py             error replies: the admin API in the API v2 envelope (register)
│   ├── requirements.txt        Python runtime dependencies
│   ├── api/tools/              run by hand: as_events_backfill.py — sends past watch events to AnimeSocial
│   ├── api/sections/           site API sections
│   │   ├── account/            /account/…: the __init__.py entry includes the parts in route order —
│   │   │                       favorites, history, progress, ratings, settings, import_storage
│   │   ├── lists/              /account/lists/…: entries, progress_event (player events)
│   │   ├── sources/            /src/…: search.py (search, episodes), media.py (dubs, videos),
│   │   │                       names.py (dub names for picking a favourite)
│   │   ├── activity.py         /account/activity: the activity graph and feed
│   │   ├── auth.py             /auth/login, logout, me, register, config: password sign-in, social settings
│   │   ├── catalog.py          /proxy/…, /shiki/…: Jikan, AniList, Shikimori
│   │   ├── images.py           /proxy/img: an image from the store, by nginx X-Accel-Redirect or as a file; HEAD
│   │   ├── comments.py         /comments…: title comments and the episode chat through AnimeSocial
│   │   ├── friends.py          /account/friends…: friends, requests, suggestions, friendship actions
│   │   ├── health.py           /health, /sources, /source-health, /adblock/…: server state
│   │   ├── messages.py         /account/messages/{id}: «Write» into the AnimeSocial dialog
│   │   ├── profile.py          /profile/…: public profile data — summary, activity, lists
│   │   ├── random.py           /random/watchable: a random title a source has
│   │   ├── realtime.py         WebSocket /ws: the frame protocol, the Origin check, sign-in by cookie
│   │   ├── reports.py          /reports, /reports/kinds: the «Не работает» report from the player
│   │   └── social_login.py     /auth/as/…: sign-in with AnimeSocial, «who is signed in», jump to the site
│   ├── admin/                  admin API for the «AsoPlay» section in AnimeSocial /cpanel (HMAC)
│   │   ├── router.py           entry: includes the parts in route order
│   │   ├── auth.py             signature, replays, errors, response envelope, pages
│   │   └── reports.py, audit.py, settings.py, titles.py, images.py, summary.py   panel sections
│   ├── modules/
│   │   ├── title_pages.py      /anime/{id}-{slug}/: the title page, the SPA shell routes
│   │   ├── title_render.py     title page HTML: meta tags, Open Graph, JSON-LD; the generic shell and the 404 stub
│   │   ├── title_cache.py      the title page cache (aviev_title_pages): written only by the server from
│   │   │                       the catalog, stale pages refreshed in the background; the page address
│   │   ├── seo.py              /sitemap.xml and /robots.txt
│   │   ├── profile_pages.py    /@handle: the profile page for crawlers and link previews (SSR)
│   │   └── player/             the player proxy /player/…, Shield, the frame bridge: routes.py (the routes),
│   │                           kodik.py (Kodik mirrors), fetch.py (the upstream request), cvh.py and hosts.py (CVH,
│   │                           Sibnet, VK), rewrite.py, rewrite_assets.py, frame.py, client.py, headers.py, urls.py,
│   │                           content.py, ads.py
│   ├── functions/
│   │   ├── social_login.py     sign-in with AnimeSocial: PKCE, the AsoPlay session linked to it, password sign-in
│   │   ├── sessions.py         AsoPlay sessions: create, check, revoke; the cookie and the current user
│   │   ├── session_people.py   the session's person from AS: cached per session, one /me per session
│   │   ├── session_me.py       /me with the session's token and what a refusal means: close, session pause, window
│   │   ├── presence.py         presence on AsoPlay: tabs and «watching»; presence_batch.py — the batch for AS
│   │   ├── as_events.py        the queue of watch events for AS: episode, completed, rating; as_events_sender.py —
│   │   │                       sends them as an events frame over the server-to-server link, with confirmation
│   │   ├── comments.py         comments in AnimeSocial: AsoPlay objects, calls with the person's token, guest cache
│   │   ├── friends.py          friends from AnimeSocial: cached ids, people, statuses, calls on a person's behalf
│   │   ├── realtime.py         the live connection hub: tabs, frames, background; realtime_presence.py —
│   │   │                       presence to friends, realtime_social.py — social events and server status,
│   │   │                       realtime_comments.py — comment thread events to subscribed tabs
│   │   ├── site_settings.py    what the panel decided: title flags, notice, features, sources, image hosts,
│   │   │                       player kinds switched off
│   │   ├── theme.py            the EDDAS theme: content versions of files, CSS bundles, importmap, the shell
│   │   ├── image_hosts.py      /proxy/img hosts: the catalog's and the panel's, the name rule, the address check
│   │   ├── image_upkeep.py     the image store: shows in one insert, removal, over 20 GiB, the panel frame
│   │   ├── image_cleanup.py    the daily cleanup, always: 90 days unseen, files without a row, stale .tmp
│   │   ├── image_fill.py       filling in advance: a whole title and its «filled» mark; the worker never dies
│   │   ├── image_queue.py      the filling queue: a title once, each at its time, night titles until 05:00
│   │   ├── image_pace.py       pace and pauses of the filling sources: image hosts, AniList, the catalog
│   │   ├── image_schedule.py   when to fill: new titles at once, the rest at night 00:30–05:00 UTC
│   │   ├── image_titles.py     what to fill: titles without a mark and not hidden, AniList banners, characters
│   │   ├── public_suffix.py    public suffixes (Public Suffix List): the panel's list takes neither them nor their parents
│   │   ├── video_reports.py    «Не работает» reports: kinds, statuses, text cleanup — for the section and the panel
│   │   ├── lists.py            list/status/favorite domain and auto-rules; counts and entries for the public profile
│   │   ├── lists_sweep.py      the 30-day rule on a schedule: once a day, a lock, catching up after downtime
│   │   ├── erasures.py         erasing people AS erased for good: the pass over its list; erasure_rules.py — what
│   │   │                       to erase, erasure_schedule.py — when (the social network's occasions and daily)
│   │   ├── progress.py         episode positions, «watched», «Watching» thresholds
│   │   ├── watch_history.py    the «Watching» history and auto status after «not watched»
│   │   ├── privacy.py          privacy flags and reading them
│   │   ├── watch_time.py       watched time for the panel overview
│   │   ├── activity.py         records activity events (the contribution graph)
│   │   ├── activity_feed.py    the event feed and the per-day graph
│   │   ├── rate_limit.py       login attempt limit and visitor IP behind the proxy
│   │   ├── source_health.py    source failure/cooldown state
│   │   ├── sources.py          video sources: the registry, keys of found objects, calls direct or via the VPN bridge
│   │   ├── native_sources.py   our own sources (old.yummyani, animevost) shaped like anicli-api
│   │   ├── source_filters.py   filters for found objects: year, dub names, unplayable and VK players, ads
│   │   ├── dub_names.py        dub names from /src/dubs to pick a favourite from: one insert a minute, up to 5000
│   │   └── player_hosts.py     player policy: the proxy host list, VK, players that do not play
│   ├── classes/
│   │   ├── db.py               AnimeSocial DB connection: settings, connect, the /health probe
│   │   ├── access_log.py       the incoming requests log without people: no query string, a person in a path is «…»
│   │   ├── accounts.py         social network people through its API: the public profile by @handle, no e-mail or login
│   │   ├── as_api.py           AnimeSocial API v2 client
│   │   ├── as_sessions.py      social network sessions of AsoPlay sessions (tokens, refresh, logout); login on/off
│   │   ├── as_tokens.py        social session tokens in aviev_as_sessions: encryption, write, read, delete
│   │   ├── as_health.py        AS on a page request's path: the «down» window on a shared failure, the keys check
│   │   ├── as_realtime.py      server-to-server link with AnimeSocial realtime
│   │   ├── token_box.py        encryption of social network tokens at rest (AES-GCM)
│   │   ├── http.py             clients (direct and through the VPN bridge), route per host, MAL pacing
│   │   ├── http_cache.py       requests through the cache: retries, one request for equal ones, the stale cache
│   │   ├── disk_cache.py       upstream cache records on disk: key, read, write, delete
│   │   ├── upstream_pause.py   catalog upstream pauses after connection failures and 429 (Retry-After)
│   │   ├── http_public.py      connections to public addresses only: the player and image proxy clients' layer
│   │   ├── http_bridge.py      out through the VPN bridge: names via DoH over the bridge, CONNECT to the checked address
│   │   ├── image_proxy.py      /proxy/img images: the store, one download per address, fetch limits
│   │   ├── image_fetch.py      one image over one path: checked redirects, images only, no compression
│   │   ├── image_store.py      the image store on disk: a file per address, the type from the bytes, the size
│   │   ├── image_limits.py     image fetch places (in all, per visitor, per host) and a host's rest after failures
│   │   ├── jikan/              MAL catalog: catalog.py (Jikan answers, filters), pages.py (MAL pages: cache, rate limit,
│   │   │                       queue), params.py (request checks), php_bridge.py (PHP runs)
│   │   ├── jikan/php/          PHP bridge, Composer manifest and lockfile
│   │   ├── adblock/            player ad-block: rules.py (AdGuard filter parsing), lists.py (loading the lists), engine.py (URL checks)
│   │   ├── vpn/                VPN bridge: xray.py (xray config and process), bridge.py (lifecycle, watchdog)
│   │   ├── sources/animevost.py native AnimeVost source adapter
│   │   └── sources/oldyummy.py native old.yummyani source adapter
│   ├── config/
│   │   ├── env.py              project root and loading .env at start-up
│   │   ├── config.py           every setting and environment variable in one place (the sections through it)
│   │   ├── sections/           environment by area: social.py (the social network link), vpn.py, adblock.py
│   │   ├── animesocial.py      AnimeSocial URL/media configuration
│   │   ├── animesocial.json    AnimeSocial public URL/media mapping
│   │   ├── db.php              AnimeSocial DB config format
│   │   ├── public_suffix_list.dat Mozilla's Public Suffix List (MPL-2.0, keep its header); to update, download
│   │   │                       https://publicsuffix.org/list/public_suffix_list.dat over it and restart
│   │   ├── server/             xray config template and the systemd unit
│   │   └── cache/              work files: HTTP cache, images, adblock, xray (not in git)
│   ├── tests/                  core checks: a section is test_{section}.py, a big one is an entry and a parts
│   │                           folder; run.py runs them, README.md says how and what each needs
│   └── migrations/
│       ├── 0000_schema.sql                       base aviev_* schema
│       ├── 2026-04-30_lists_privacy_activity.sql lists, privacy, activity and compatibility
│       ├── 2026-10-30_admin_panel.sql            reports, title flags, site settings, audit log, watch time
│       ├── 2026-10-30_as_sessions.sql            sign-in with AnimeSocial sessions
│       ├── 2026-10-30_presence.sql               presence settings
│       ├── 2026-10-31_task_runs.sql              background task marks (the 30-day rule)
│       ├── 2026-11-02_as_events.sql              the queue of watch events for AnimeSocial
│       └── 2026-11-02_title_pages_server.sql     the title page cache — from the server only
├── tools/
│   ├── guard/                  refactoring guards: lengths, imports, docblocks, contract, responses, styles (all.py)
│   └── qa/                     browser QA of the screens: eddas-qa.cjs and the scenarios in scenarios/
├── .env.example                environment template
├── COPYRIGHT                   proprietary copyright notice
└── .gitignore                  ignored local/runtime artifacts
```

---

## Stack

- **Frontend:** plain HTML, CSS and JavaScript ES modules, the EDDAS design system
  (shared with AnimeSocial), Onest and Unbounded fonts, Font Awesome Free 7.3.1, all
  served locally.
- **Backend:** Python 3.11+, FastAPI, Uvicorn, httpx.
- **Database:** MySQL 8 / OpenServer-compatible AnimeSocial database.
- **Auth:** existing AnimeSocial users table + project-local `aviev_sessions`.
- **Metadata:** Jikan, AniList, Shikimori.
- **Embedded parser:** Jikan 5.0.0, PHP 8.4.4+ with DOM and mbstring.
- **Player layer:** same-origin iframe/media proxy, sandbox bridge,
  request-level ad filtering.
- **Network bridge:** optional xray (VLESS + Reality or Shadowsocks) through `.env`.

---

## Owner Deployment

This section is for the project owner and explicitly licensed operators only.
Publishing operational instructions does not grant permission to use, copy,
deploy, host or redistribute the project.

Install Python dependencies:

```bash
pip install -r core/requirements.txt
```

Install the pinned parser dependencies:

```bash
composer --working-dir=core/classes/jikan/php install --no-dev --no-scripts --no-plugins --optimize-autoloader
```

Use a currently patched PHP 8.4/8.5 release. Windows detects OSPanel PHP;
Linux uses `php` from PATH. Set `AV_JIKAN_PHP` in `.env` to override the path.
No separate PHP website, Jikan REST deployment, Docker, MongoDB or search
server is required. Python fetches MyAnimeList HTML and Jikan parses it in a
CLI child process without network access. Results are cached, concurrent
identical requests are coalesced, and uncached MAL requests are limited to
one per second per AsoPlay process. MAL must remain reachable: this is an
embedded parser, not an offline copy of its database. `/health.catalog`
reports the parser version and runtime readiness, not MAL availability.

Create runtime configuration:

```bash
copy .env.example .env
```

Apply database schema in order:

```bash
mysql -u root AnimeSocial < core/migrations/0000_schema.sql
mysql -u root AnimeSocial < core/migrations/2026-04-30_lists_privacy_activity.sql
mysql -u root AnimeSocial < core/migrations/2026-10-30_admin_panel.sql
mysql -u root AnimeSocial < core/migrations/2026-10-30_as_sessions.sql
mysql -u root AnimeSocial < core/migrations/2026-10-30_presence.sql
mysql -u root AnimeSocial < core/migrations/2026-10-31_task_runs.sql
mysql -u root AnimeSocial < core/migrations/2026-11-02_as_events.sql
mysql -u root AnimeSocial < core/migrations/2026-11-02_title_pages_server.sql
mysql -u root AnimeSocial < core/migrations/2026-11-05_progress_last_seconds.sql
mysql -u root AnimeSocial < core/migrations/2026-11-10_dub_names.sql
mysql -u root AnimeSocial < core/migrations/2026-11-16_image_store.sql
mysql -u root AnimeSocial < core/migrations/2026-11-24_erasures.sql
```

Start the application:

```bash
python -B -m core
```

Default local URL:

```text
http://127.0.0.1:8787
```

The app listens on 127.0.0.1 only; a reverse proxy (nginx, aaPanel on prod) serves it outside. The proxy sets
`X-Real-IP` itself and must run without its own cache. aaPanel turns on `proxy_cache cache_one` for every site in
its `proxy.conf`, and with a cache on nginx does not pass `Range` to the app: a big VK MP4 cannot be seeked, an
episode does not play to its end, and auto-next never fires. Turn the cache off for the site in a separate file
that aaPanel does not rewrite when the site is edited:

```nginx
# /www/server/panel/vhost/nginx/extension/<site>/asoplay.conf
proxy_cache off;
proxy_buffering off;

# The /proxy/img image store (AV_IMG_ACCEL=1): the app finds the file, nginx sends the bytes. The one-year cache
# goes only on a successful answer (no always), so a browser never keeps a 404 of a removed file; CSP and nosniff
# go on every answer
location ^~ /_asoplay_img/ {
    internal;
    alias /www/asoplay-img/;
    add_header Cache-Control "public, max-age=31536000, immutable";
    add_header Content-Security-Policy "sandbox; default-src 'none'; style-src 'unsafe-inline'" always;
    add_header X-Content-Type-Options nosniff always;
}
```

Do not enable the cache in aaPanel's reverse proxy settings: it caches everything, ignoring `Set-Cookie` and
`Cache-Control`. After an nginx change and after every deploy, check against the site:
`SITE=https://<site> node tools/qa/eddas-qa.cjs autonext`.

Health endpoint:

```text
GET /health
```

Expected response:

```json
{
  "ok": true,
  "sources": ["..."],
  "vpn": true,
  "db": {
    "ok": true,
    "aviev_schema_present": true
  },
  "adblock": {
    "enabled": true,
    "ready": true
  },
  "source_health": {
    "...": {
      "available": true
    }
  }
}
```

---

## Configuration

The backend reads runtime settings from `.env`, `core/config/db.php` and
`core/config/animesocial.json`; every variable is declared in `core/config/config.py` (the social network link, the
VPN bridge and ad blocking live in `core/config/sections/` and are read through it).

Important environment groups:

- `AV_BIND_HOST`, `AV_BIND_PORT` — FastAPI bind address.
- `AV_LOG_HTTP` — `1` brings back the «HTTP Request» lines of outgoing requests (httpx), for debugging only: their
  addresses hold people's ids at the social network, visitors' addresses and player link signatures. Off by default.
- `AV_SITE_URL`, `AV_SITE_NAME` — canonical SEO URLs and site name.
- `AV_ALLOWED_ORIGINS` — CORS origins for development or production.
- `AV_DB_*` — optional DB overrides.
- `AV_COOKIE_SECURE`, `AV_COOKIE_SAMESITE`, `AV_SESSION_TTL_DAYS` — session
  cookie behavior.
- `AV_ANIMESOCIAL_SITE_URL` — AnimeSocial public host override.
- `AV_AS_CLIENT_ID`, `AV_AS_CLIENT_SECRET` — AsoPlay's client keys in AnimeSocial
  («Панель → Система → Сайты-клиенты»); sent with every API request together with the
  person's address and browser.
- `AV_AS_LOGIN`, `AV_TOKEN_KEY` — sign-in with AnimeSocial: the switch and the key that
  encrypts social network tokens (32 bytes in base64). `AV_AS_API_URL`,
  `AV_AS_REDIRECT_URI` — API and return addresses when they cannot be derived from the
  AnimeSocial address and the current request. `AV_AS_ORIGINS` — extra social network site
  addresses that `/auth/as/whoami` answers with cookies.
- `AV_AS_CA` — which certificates to trust in requests to the social network: a CA file path or
  `system` for the system store (a local OSPanel engine with a self-signed certificate).
  Empty means the certifi bundle.
- `AV_ADMIN_SECRET` — the shared secret that signs requests from the «AsoPlay» section of the
  AnimeSocial panel (the same as in the section settings on the social network). The panel calls
  `127.0.0.1:8787/api/admin/…` from the same machine; through the public proxy the API does not answer.
  Empty switches the API off.
- `AV_LISTS_SWEEP_AT` — when the 30-day rule runs: UTC «HH:MM», 04:00 by default; anything else is logged as an
  error and falls back to 04:00, `off` turns the schedule off. Once a day the run moves an auto «Watching» title
  nobody has watched for 30 days to «Dropped»; after downtime the missed run happens right at start.
- `AV_ADBLOCK_ENABLED`, `AV_ADBLOCK_FILTER_URLS`, `AV_ADBLOCK_CACHE_TTL` — player Shield filtering behavior:
  the filter switch, custom lists and how long the lists stay cached, in seconds (a day by default, at least an
  hour). The lists refresh without a restart, when the soonest cache expires; a list that fails to download comes
  from its old cache and is tried again in 15 minutes.
- `AV_ADBLOCK_REGEX_LIMIT`, `AV_ADBLOCK_SNIPPET_LIMIT` — parser safety limits
  for runtime filters.
- `AV_IMG_DIR`, `AV_IMG_ACCEL`, `AV_IMG_FILL` — the `/proxy/img` image store: its folder (on production outside
  the site folder, otherwise `core/config/cache/img-store`), files served by nginx through `X-Accel-Redirect` (`1`;
  needs the internal location `/_asoplay_img/`) and filling in advance (`1`; without it an image is downloaded at
  its first show).
- `AV_PLAYER_PROXY_MAX_TEXT_REWRITE` — maximum textual player resource size for
  rewriting.
- `AV_VPN_ENABLED` — `0` temporarily disables the xray bridge without erasing the
  server settings.
- `AV_VPN_SCOPE` — who uses the bridge: `all` (default) — a fallback for every
  upstream request and video source; `images` — only images of hosts the panel
  sends through the bridge (via vpn), everything else goes direct only.
- `AV_VPN_URL` — `vless://` share link (VLESS + Reality) for the xray bridge.
  Requests go out directly; only a request to a host that is unreachable
  directly is retried through the bridge, and that host then uses the bridge
  first for 10 minutes. Players always connect directly.
- `SS_ADDRESS`, `SS_PORT`, `SS_METHOD`, `SS_PASSWORD` — Shadowsocks for older
  servers; used only when `AV_VPN_URL` is not set.
- `AV_VPN_CONFIG` — path to a full xray config used instead of the template;
  used only when neither `AV_VPN_URL` nor Shadowsocks is set. AsoPlay always
  sets `routeOnly` on inbounds with sniffing: the name from TLS only picks the
  route, and the destination stays the checked IP. `routing.domainStrategy`
  stays yours: with `IPIfNonMatch` xray resolves that name with its own DNS, and
  the query may go past the VPN. That leaks the name but does not reach the
  internal network; to avoid it, use `AsIs`, as the template does. Images go
  only through an xray that AsoPlay started itself: another xray on the same
  port is not used for them.

Production secrets must stay outside Git. Never commit real passwords, tokens,
private proxy credentials, session data or private keys.

---

## Data Model

The application creates and owns only tables with the `aviev_` prefix. Existing
AnimeSocial tables remain the source of identity and login credentials.

Password login is protected against guessing with the same limits as the AnimeSocial
site: at most 20 failed attempts from one address and 8 per login within 15 minutes,
then status 429 with `Retry-After`. The visitor address comes from `X-Real-IP`, set by
the nginx in front of AsoPlay; proxy headers are trusted only on requests from 127.0.0.1.

Sign-in with AnimeSocial (`core/functions/social_login.py`) is OAuth 2.0 + PKCE on top of the social
network's API v2: the button leads to `/auth/as/start`, the social network asks «Войти в
AsoPlay?» and returns a code to `/auth/as/callback`, and AsoPlay exchanges it for tokens and
opens its own session. The social network device session is kept in `aviev_as_sessions`
with encrypted tokens and ends when the user signs out of AsoPlay; the sign-in on the social
network site itself stays. The page asks the social network who is signed in in this browser
(`/api/v2/auth/web/session`): such a person sees «Продолжить как Имя Фамилия» with «Войти через
почту» under it, everyone else sees the mail form, and a guest on any page gets a «Имя Фамилия,
это вы?» card. In the other direction the social network site asks AsoPlay through
`/auth/as/whoami` and signs in as the same account through `/auth/as/to-social`. The feature turns on with
`AV_AS_LOGIN=1` once `AV_TOKEN_KEY` is set, the `cryptography` package is installed and the
social network engine allows the return address. With the social network on, the email form
signs in through it too (`POST /auth/login` with the client keys): the social network checks the
password, sign-in is by email only, as on its site, and the person gets the same AsoPlay session on
the social network as after the button. Without client keys the form checks the password against the
social network's table and accepts a login or an email. Someone signed in by email earlier links
their session to the social network through the same AnimeSocial sign-in; if another account is open
on the social network, the sign-in is refused instead of switching the person.

The live connection (`core/functions/realtime.py`, `design/EDDAS/js/realtime.js`). Every tab holds a WebSocket `/ws`
opened from AsoPlay's own pages (the Origin is checked): it says whether it is on screen and what the
player is playing, only when that changes; the server sends its status (sources, VPN — tabs used to
ask `/health` every 30 seconds) and friends' events. WebSocket ping frames notice a dead link, and the
tab reconnects by itself.

Presence and friends (`core/functions/presence.py`). A person is on AsoPlay while at least one of their tabs
is open and on screen, and for 30 seconds after, so a reload does not flash «left». Friends who are on
the site get the event at once. The server reports presence to the social network over a standing
server-to-server link (`core/classes/as_realtime.py`): a snapshot on connect, then every change; back come
its people's events: a friend came to the social network or left, a friendship changed, a page was
banned, or the person deleted the account. A ban or a deletion closes all the person's sessions and tabs
(close code 4001); a deletion adds the reason `account_deleted`, so the tab shows «Аккаунт удалён», and
friends' open tabs get `friend_deleted`. While the link is down, the `POST /clients/presence` batch every minute takes over. Friends see
«онлайн на AsoPlay» and «смотрит «…»» on the social network. The social network accepts the mark for people who have
an AsoPlay session on it, and the «watching» link only on the client's site address from the social
network panel. `/my/friends` takes friends from the social network (`GET /users/{id}/friends/ids` and
`GET /users?ids=` with the social session token) and who is on AsoPlay and what they watch from this
server; the «Друзья» block on a title page adds whose lists have the title. `aviev_privacy` holds two
settings: `hide_presence` shows nobody that the person is here, `show_watching` (off by default) shows
friends what they watch; hidden lists stay out of the block.

Erasure (`core/functions/erasures.py`). Twelve months after someone deletes their account, AnimeSocial erases it for
good and lists it at `GET /clients/erasures`. AsoPlay then erases what it keeps about the person: lists, ratings,
history, progress, favourites, dubs, settings, privacy, activity, import marks, queued events and sessions. Reports
stay, without an author (`user_id` NULL; the panel shows «—» and gets `admin_changed` for reports). The moderators'
log and signatures are untouched. The decisions are in `core/functions/erasure_rules.py`.
- A person is erased only when the social network returns them as the erased stub (`deactivated: "deleted"`, and
  `deleted` not `true`; §18). There is one check per page of the list, `GET /users?ids=`. If it still returns the
  person, leaves them out, does not answer, or a record is broken, the pass stops and the cursor stays.
- Each person is one transaction, together with the cursor in `aviev_cursors`. A database failure rolls that person
  back and stops the pass. The cursor only grows, so a repeat is harmless.
- Passes by the cursor run on every connection to the social network's realtime and on its `account_erased` signal
  (`core/functions/erasure_schedule.py`), one at a time. Daily at 04:30 UTC a full pass goes over the whole list
  again and leaves the cursor alone. The log holds numbers and erasure record ids, not people.
- Open tabs of an erased person close after the commit; the same rows are erased once more a few seconds later.
- `tools/guard/erasure_tables.py` fails when an `aviev_*` table or a person column in the migrations has no
  decision (erase, keep without an author, or leave alone), or has two.

Watch events (`core/functions/as_events.py`) count toward AnimeSocial's compendium tasks and achievements: an
episode the player finishes for the first time, a finished title, and a rating. A title counts as finished when
its last episode by the server's catalog is finished for the first time (`core/functions/title_completion.py`:
the title has finished airing and the episode number equals the episode count), whatever the lists say; a title
not yet in the page cache counts once it is loaded. A manual «Просмотрено» and imports give no events. An event is written to `aviev_as_events` in the same transaction as the
action itself, only for people with a live AnimeSocial session, and goes out as an `events` frame over the same
server-to-server link (`core/functions/as_events_sender.py`). Only an `events_ok` answer removes it from the queue;
after a failure or a break it goes again, and AnimeSocial never counts a repeat twice. It does not count events
older than 8 days. A command sends past actions (without `--apply` it only counts):

```bash
python -m core.api.tools.as_events_backfill --since 2026-10-30 --apply
```

Core project tables:

- `aviev_sessions` — HTTP-only login sessions.
- `aviev_user_lists` — canonical title status + favorite flag.
- `aviev_watch_history` — continue-watching feed.
- `aviev_episode_progress` — per-episode progress.
- `aviev_title_ratings` — personal ratings.
- `aviev_dub_prefs` — preferred dubbing per title.
- `aviev_dub_names` — dub names the player has met, to pick a favourite from (up to 5000; the rarest go).
- `aviev_account_settings` — account toggles and the favourite dub.
- `aviev_privacy` — public profile privacy controls and presence on AsoPlay.
- `aviev_as_sessions` — AnimeSocial device sessions behind sign-in with AnimeSocial.
- `aviev_activity` — contribution/activity graph events.
- `aviev_title_pages` — canonical SEO title-page cache.
- `aviev_import_marks` — one-time localStorage import markers.
- `aviev_task_runs` — the last run of each background task (the 30-day rule).
- `aviev_as_events` — watch events for AnimeSocial, kept until it confirms them.

`aviev_activity` uses a unique deduplication index:

```sql
UNIQUE KEY uq_act_dedup (user_id, day, kind, mal_id, meta(64))
```

---

## Security

- Session tokens are stored on the server and sent through HTTP-only cookies.
- Private account endpoints require authenticated sessions.
- Public profile endpoints enforce privacy rules on the server.
- The player accepts iframe `postMessage` events only from the expected source
  window.
- AsoPlayer uses explicit bridge messages for screenshots, context-menu actions
  and menu closing when clicks happen inside sandboxed iframes.
- AsoPlay Shield routes player resources through a same-origin layer, filters
  ad URLs and blocks popup/top-navigation flows.
- Proxy endpoints are constrained to specific API/media scenarios.
- `/proxy/img` takes images only from the catalog's hosts and the panel's list and only from public addresses:
  through the VPN bridge a name is resolved by DoH over the bridge itself, and the bridge connects to exactly the
  checked address. Every redirect is checked, and https to http is refused. Only JPEG, PNG, GIF, WebP and AVIF
  without compression are served, up to 8 MB, with `Content-Security-Policy: sandbox` and
  `X-Content-Type-Options: nosniff`; the type comes from the bytes themselves, and what is not a raster image is
  not kept. Store misses are limited per visitor, upstream fetches by how many run at once, and the store by size
  (20 GiB) and age (90 days without a show).
- `robots.txt` blocks internal account/auth/proxy/source endpoints.

---

## Copyright and License

This repository is **not open source**.

Copyright © Chepela Daniel Maximovich (x0doit). All rights reserved.

No license is granted to any third party. Without direct written permission from
the copyright owner, no person or organization may use, copy, download, mirror,
modify, run, deploy, host, distribute, sublicense, resell, publish, repackage,
train on, index into a dataset, or create derivative works from this repository
or any part of it.

Full proprietary notice: [`COPYRIGHT`](./COPYRIGHT).

Licensing inquiries: <https://crazydev.pro/>
