"""
Сборка AsoPlay на FastAPI: приложение, CORS, жизненный цикл (core/lifecycle.py), связи слоёв, роутеры, обработчики
ошибок, статика.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запуск — python -m core (core/__main__.py). Первым делом env.load(): настройки в core/config/config.py читают
окружение при импорте. Маршруты живут в разделах core/api/sections, страницы — в core/modules, админ-API — в
core/admin; здесь они подключаются в том порядке, от которого зависит, какой маршрут выигрывает. Связи слоёв, которые
нельзя импортировать снизу вверх, core.py задаёт явными строками до первого запроса. Ответы об ошибках —
core/api/http.py (register), статика и оболочка SPA — core/static.py (mount, последней строкой: маршруты оболочки
идут после API).
"""
from __future__ import annotations

import logging

log = logging.getLogger("asoplay")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

from core.config import env

env.load()  # до остальных импортов: настройки в core/config/config.py читают окружение при импорте
from core.config import config  # noqa: E402

config.quiet_http_logs()  # адреса исходящих запросов — с id людей: в журнал только с AV_LOG_HTTP=1 (отладка)

# VPN must not start during import — that was the old bug. core/lifecycle.py arms it from the
# FastAPI startup event below. Importing the module is cheap and side-effect free.
from core import lifecycle, static
from core.admin import router as admin_router, social as admin_social, summary as admin_summary
from core.api import http as api_http
from core.api.sections import account, activity, auth, catalog, friends, health, lists, messages, profile, social_login
from core.api.sections import comments, images, random as random_api, realtime as realtime_ws, reports, repost
from core.api.sections import sources as source_api
from core.api.sections.sources import probes as source_probes
from core.classes.jikan import catalog as jikan_catalog
from core.functions import realtime, realtime_social, sessions, site_settings, source_health, sources
from core.functions.selfcheck import loop as selfcheck_loop, publish as selfcheck_publish
from core.modules import profile_pages, seo, title_pages
from core.modules.player import cors as player_cors, probes as player_probes, routes as player_proxy


from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware


# ---------- app ----------
log.info("CORS allowed origins: %s", config.ALLOWED_ORIGINS)

app = FastAPI(title="AsoPlay Backend", version="2.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=config.ALLOWED_ORIGINS,
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)


app.add_middleware(player_cors.NullOriginCors)  # Origin: null плееров в песочнице; внешний, как и прежде


# ---------- lifecycle ----------
@app.on_event("startup")
async def _startup() -> None:
    """Запуск — core/lifecycle.py: обычный старт или группа процесса при замене без простоя (core/worker.py)."""
    await lifecycle.startup()


@app.on_event("shutdown")
async def _shutdown() -> None:
    """Остановка в обратном порядке — core/lifecycle.py."""
    await lifecycle.shutdown()


# ---------- связи слоёв ----------
# Вкладкам по живому соединению (/ws): то же, что им нужно из /health, без запроса в базу, и то, что
# решили в панели Anime Social (плашка, скрытые и 18+ тайтлы, способы входа) — правка видна сразу
realtime_social.status_provider = lambda: {
    "ok": True,
    "sources": sources.player_sources(),
    "cooling": sources.player_cooling(),
    "site": site_settings.public_state(),
}
# Источник начал остывать или успех снял остывание — состояние вкладкам сразу, конец остывания — таймером хаба
source_health.announce = realtime.hub.cooling_changed
realtime_ws.extra_origins = {o.rstrip("/") for o in config.ALLOWED_ORIGINS if o != "*"}
# Соцсеть сказала, что сессии больше нет: её вкладки переподключаются гостями (sessions не импортирует realtime)
sessions.on_closed = realtime.drop_session
site_settings.listeners.append(lambda _what: realtime.status_changed())
admin_summary.loaded_sources = sources.all_sources
# Самопроверка (core/functions/selfcheck) пробует виды плеера и источники функциями modules и api — их даёт обвязка
selfcheck_loop.probe_player = player_probes.probe
selfcheck_loop.probe_source = source_probes.probe
# Смены самопроверки — панели кадр соцсети admin_changed {tab: players | sources | overview} (§16), как у жалоб
selfcheck_publish.announce = lambda tab: realtime.hub.later_from_thread(
    0, realtime.hub.social.send, {"type": "admin_changed", "tab": tab})
# Каталог (core/classes/jikan) ниже site_settings и не импортирует его: скрытые по жалобе правообладателя
# тайтлы он берёт из функций, которые core.py регистрирует здесь, до первого запроса.
jikan_catalog.register_title_filter(hidden=site_settings.hidden, visible=site_settings.visible)


# ---------- theme files first ----------
# Файлы темы (~100 на заход) — до маршрутов API: их адреса /design/EDDAS/… у API не заняты (core/static.py)
static.mount_theme(app)


# ---------- register sibling routers ----------
# Разделы, чьи маршруты до деления core.py висели прямо на app, — первыми и в прежнем порядке
app.include_router(health.router)
app.include_router(source_api.router)
app.include_router(random_api.router)
app.include_router(catalog.router)
app.include_router(images.router)
app.include_router(auth.router)
app.include_router(social_login.router)
app.include_router(account.router)
app.include_router(friends.router)
app.include_router(messages.router)
app.include_router(repost.router)
app.include_router(comments.router)
app.include_router(realtime_ws.router)
app.include_router(lists.router)
app.include_router(activity.router)
app.include_router(profile.router)
app.include_router(profile_pages.router)
app.include_router(player_proxy.router)
app.include_router(player_proxy.kodik_router)
app.include_router(title_pages.router)
app.include_router(seo.router)
app.include_router(reports.router)
app.include_router(admin_router.router)
app.include_router(admin_social.router)  # блок «Аниме» в профиле соцсети: её сервер спрашивает списки человека
api_http.register(app)  # ответы об ошибках: админ-API в обёртке API v2 (core/api/http.py)


# Оболочка SPA — последней: её маршруты не перехватят API (core/static.py)
static.mount_shell(app)
