"""
Жизненный цикл AsoPlay: что запускается при старте сервера и останавливается при остановке — по группам замены без
простоя.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

core.py зовёт startup и shutdown из обработчиков FastAPI. Группы:
- процесса — у каждого процесса своё: память процесса (core/classes/memory.py: первой при старте, до первых потоков,
  последней при остановке), пул соединений с базой (сразу за ней при старте, перед ней при остановке), реестр
  источников, решения панели, каталог, реклама, клиент плеера, хаб вкладок без связи с соцсетью, связи title_cache;
- «связь и задачи» — связь с соцсетью и фоновые задачи: пакет присутствия, стирания, события просмотра, уведомления
  о новых сериях, правило 30 дней, хранилище картинок, самопроверка;
- «мост» — xray и его сторож.
Обычный старт — все три сразу, мост первым, как было. Новый процесс замены (deferred, ставит core/worker.py)
стартует с одной группой процесса и запретом моста (bridge.banned); link_and_tasks и bridge зовёт worker по слову
родителя. Прежний процесс уходит: leave (задачи, пакет присутствия, связь) и close_tabs, остальное — обычный shutdown.
"""
from __future__ import annotations

import asyncio
import logging
import time

from core.admin import summary as admin_summary
from core.api.sections import catalog as catalog_routes
from core.classes import db, http, http_cache, image_proxy, memory
from core.classes.adblock import engine as adblock
from core.classes.jikan import catalog as jikan_catalog
from core.classes.vpn import bridge as vpn_bridge
from core.config import animesocial
from core.functions import (
    as_events_sender, episode_lists, erasure_schedule, image_cleanup, image_schedule, image_upkeep, lists_sweep,
    new_episodes, presence_batch, realtime, site_settings, source_routing as routing, sources, title_completion,
)
from core.functions.selfcheck import loop as selfcheck_loop
from core.modules import title_cache
from core.modules.skip import job as skip_job
from core.modules.player import routes as player_proxy

log = logging.getLogger("asoplay")

# Новый процесс замены без простоя: при старте — только группа процесса (ставит core/worker.py)
deferred = False


def _bridge_up() -> None:
    """Поднять мост; журнал старта — как был."""
    if vpn_bridge.activate():
        log.info("VPN bridge active via %s", vpn_bridge.VPN_PROXY_URL)
    else:
        log.info("VPN bridge not active — falling back to direct outbound")


async def startup() -> None:
    """Обычный старт: мост и его сторож, группа процесса, связь и задачи. Новый процесс замены — запрет моста и группа
    процесса; дальше его ступени (link_and_tasks, bridge)."""
    memory.start()  # первой строкой, до первых потоков: предел куч glibc считает один раз (core/classes/memory.py)
    db.pool_on()  # пул соединений — до первого обращения к базе; без запуска сервера connect() открывает на вызов
    if deferred:
        vpn_bridge.banned = True
    else:
        await asyncio.to_thread(_bridge_up)  # activate ждёт порт до 8 с — в потоке, как у bridge()
        vpn_bridge.start_watchdog()
    # Реестр источников — здесь, а не при импорте: импорт приложения не тянет anicli-api (около 2,6 с и 17 модулей)
    await asyncio.to_thread(sources.startup)
    admin_summary.STARTED_AT = time.time()
    await asyncio.to_thread(site_settings.state.load)
    # animesocial.json читается раз за процесс (lru_cache): здесь, в потоке, а не в первом событии соцсети
    await asyncio.to_thread(animesocial.get_config)
    await jikan_catalog.startup()
    await adblock.startup()
    await player_proxy.startup()
    await realtime.startup(link=False)
    # Досмотр тайтла, которого нет в кеше страниц: каталог грузит title_cache, досмотр засчитает проверка после
    # записи страницы (core/functions/title_completion.py), а списки, которые она поменяла, уйдут людям кадром
    # «lists», как у правила 30 дней. Запись, отставшую от карточки Shikimori, перечитывает круг новых серий. Тайтл,
    # открытый в приложении (ответ карточки Shikimori), title_cache ставит в кеш страниц для карты сайта.
    # Подключается здесь, до первого запроса
    title_cache.bind_loop(asyncio.get_running_loop())
    title_completion.unknown_title = title_cache.refresh_soon
    title_completion.lists_moved = lists_sweep.announce
    new_episodes.refresh_page = title_cache.refresh_later
    catalog_routes.title_opened = title_cache.opened
    if not deferred:
        await _start_link_and_tasks()


async def _start_link_and_tasks() -> None:
    """Пакет присутствия, стирания (их флаг — до связи: первое подключение, snapshot_ok, уже повод), связь с
    соцсетью и отправка событий просмотра по ней, уведомления о новых сериях, правило 30 дней, хранилище картинок,
    свой поиск опенинга, самопроверка."""
    await presence_batch.startup()
    await erasure_schedule.startup()
    realtime.hub.social.start()
    await as_events_sender.startup(realtime.hub.social)
    await new_episodes.startup()
    await lists_sweep.startup()
    await image_upkeep.startup()
    await image_cleanup.startup()
    await image_schedule.startup()
    await skip_job.startup()
    await selfcheck_loop.startup()


async def link_and_tasks() -> None:
    """Ступень «связь и задачи» нового процесса: решения панели заново (правка после его старта попала только в
    прежний), потом связь — снимок соцсети строится из его вкладок, — и задачи."""
    await asyncio.to_thread(site_settings.state.load)
    await _start_link_and_tasks()


async def bridge() -> None:
    """Ступень «мост» нового процесса — прежний вышел: xray (activate ждёт порт до 8 с — в потоке) и сторож, потом
    снять запрет."""
    await asyncio.to_thread(_bridge_up)
    vpn_bridge.start_watchdog()
    vpn_bridge.banned = False


async def leave() -> None:
    """Прежний процесс уходит: фоновые задачи и пакет присутствия — стоп с ожиданием отмены, затем связь с соцсетью
    без переподключения. Дальше ни кадров соцсети, ни «ушёл»: снимок нового процесса заменит всё."""
    await selfcheck_loop.shutdown()
    await skip_job.shutdown()  # идущая серия бросается сразу: её закачка — новому процессу
    await image_schedule.shutdown()
    await image_cleanup.shutdown()
    await image_upkeep.shutdown()
    await lists_sweep.shutdown()
    await new_episodes.shutdown()
    await as_events_sender.shutdown()
    await erasure_schedule.shutdown()
    await presence_batch.shutdown()
    await realtime.hub.quiet()


def people() -> dict[int, int]:
    """Люди с открытыми вкладками и число их вкладок, без гостей — «отпустил» родителю."""
    return {uid: len(conns) for uid, conns in realtime.hub.by_user.items() if conns}


async def close_tabs() -> None:
    """Вкладки — с кодом 1012: они переподключатся, уже к новому процессу."""
    await realtime.hub.stop()


async def shutdown() -> None:
    """Остановка в обратном порядке; клиенты источников через мост VPN закрывает source_routing.shutdown()."""
    await selfcheck_loop.shutdown()
    await skip_job.shutdown()
    await image_schedule.shutdown()
    await image_cleanup.shutdown()
    await image_upkeep.shutdown()
    await lists_sweep.shutdown()
    await new_episodes.shutdown()
    await as_events_sender.shutdown()
    await realtime.shutdown()
    await erasure_schedule.shutdown()
    await presence_batch.shutdown()
    await player_proxy.shutdown()
    await adblock.shutdown()
    await jikan_catalog.shutdown()
    await image_proxy.shutdown()
    await http_cache.shutdown()
    await http.shutdown()
    await episode_lists.shutdown()  # до клиентов источников: идущие запросы списков серий ещё держат их
    await routing.shutdown()
    vpn_bridge.shutdown()
    db.pool_off()  # после остановок выше: они ещё пишут в базу; занятые соединения закроются при возврате
    memory.stop()  # последней: поток возврата памяти начался первым
