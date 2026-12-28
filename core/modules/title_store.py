"""
Хранение страниц тайтлов: адрес страницы (slug), чтение и запись aviev_title_pages, сброс записи для панели.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Запись — то, что показывает страница тайтла: названия, описание, постер, год, вид, статус, серии, оценка, жанры,
студии; fresh_until — до какого времени она свежая (TTL_FRESH, а без русского названия — короче: срок передаёт
fetch_and_store). Запись узнала, что тайтл вышел целиком, — досмотр по каталогу (title_completion). Адрес —
/anime/{mal_id}-{slug}/: slug латиницей из названия, занят — с суффиксом mal_id, нет — mal-{id}. Заполняет кеш
core/modules/title_cache.py; эти имена берут через него (title_cache.load_cached, title_cache.store_title, …). База
и часы записи — здешние connect и utc_now: проверки подменяют их тут (title_store.connect), а не в title_cache.
"""
from __future__ import annotations

import json
import re
import unicodedata
from datetime import timedelta
from typing import Any

from core.classes.clock import utc_now
from core.classes.db import connect
from core.config.config import SITE_URL
from core.functions import title_completion

TTL_FRESH = timedelta(days=7)


# ---------- slug helpers ----------
_NON_ALNUM = re.compile(r"[^a-z0-9]+")


def _slugify(text: str) -> str:
    """Латинский slug из названия, до 80 знаков; слишком короткий или из одних цифр — пусто."""
    if not text:
        return ""
    # transliterate lossy but predictable; latin-only slugs work best for URLs
    norm = unicodedata.normalize("NFKD", text)
    ascii_only = norm.encode("ascii", "ignore").decode("ascii").lower().strip()
    slug = _NON_ALNUM.sub("-", ascii_only).strip("-")
    # Очень короткие («ii», «3», «2007») или цифровые — бессмысленны в URL: пусто, а дальше fallback `mal-{id}`
    if len(slug) < 3 or slug.isdigit():
        return ""
    return slug[:80]


def canonical_path(mal_id: int, slug: str) -> str:
    """Путь страницы тайтла: /anime/{mal_id}-{slug}/."""
    return f"/anime/{mal_id}-{slug}/"


def canonical_url(mal_id: int, slug: str) -> str:
    """Полный адрес страницы тайтла на сайте."""
    return f"{SITE_URL}{canonical_path(mal_id, slug)}"


# ---------- cache read/write ----------
def _row_to_dict(row: tuple) -> dict[str, Any]:
    """Строка aviev_title_pages → словарь: genres_json — в список genres, snapshot_json — в словарь snapshot (нет —
    None), score — в float."""
    keys = ["mal_id", "slug", "title_ru", "title_en", "title_jp", "synopsis", "poster_url", "banner_url", "year",
            "kind", "airing_status", "episodes_total", "score", "genres_json", "studios", "cached_at", "fresh_until",
            "publish_state", "snapshot_json"]
    data: dict[str, Any] = dict(zip(keys, row))
    try:
        genres = json.loads(data["genres_json"]) if data.get("genres_json") else []
    except (TypeError, json.JSONDecodeError):
        genres = []
    data["genres"] = genres if isinstance(genres, list) else []
    try:  # снимок для каркаса страницы (core/modules/title_snapshot.py); нет его или не словарь — None
        snapshot = json.loads(data.pop("snapshot_json", None) or "null")
    except (TypeError, json.JSONDecodeError):
        snapshot = None
    data["snapshot"] = snapshot if isinstance(snapshot, dict) else None
    if data.get("score") is not None:
        data["score"] = float(data["score"])
    return data


def load_cached(mal_id: int) -> dict[str, Any] | None:
    """Тайтл из кеша страниц; нет его там — None."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute(
            """SELECT mal_id, slug, title_ru, title_en, title_jp, synopsis,
                      poster_url, banner_url, year, kind, airing_status,
                      episodes_total, score, genres_json, studios,
                      cached_at, fresh_until, publish_state, snapshot_json
                FROM aviev_title_pages WHERE mal_id=%s LIMIT 1""",
            (mal_id,),
        )
        row = cur.fetchone()
    if not row:
        return None
    return _row_to_dict(row)


def stale(info: dict[str, Any]) -> bool:
    """Запись кеша устарела: срок fresh_until прошёл или его нет."""
    return info.get("fresh_until") is None or info["fresh_until"] <= utc_now()


def store_title(payload: dict[str, Any], *, sweep: bool = True, fresh_for: timedelta = TTL_FRESH) -> dict[str, Any]:
    """Записать тайтл из каталога в кеш — новый или поверх прежнего. Запись узнала, что тайтл вышел целиком, —
    досмотр и списки тем, кто уже досмотрел его последнюю серию (title_completion.title_finished; sweep=False — без
    этого, для подсчёта досылки); fresh_for — срок записи. Возвращает mal_id, slug, cached_at и fresh_until."""
    now = utc_now()
    fresh_until = now + fresh_for
    mal_id = int(payload["mal_id"])
    # slug — из латинского названия: кириллицу ASCII-срез всё равно вырезал бы (/anime/1-cowboy-bebop/)
    slug = _slugify(payload.get("title_en") or payload.get("title_ru") or payload.get("title_jp") or "")
    if not slug or slug == "anime":
        slug = f"mal-{mal_id}"
    finished = sweep and str(payload.get("airing_status") or "").strip() == title_completion.FINISHED
    found = None
    with connect() as conn:
        cur = conn.cursor()
        before = title_completion.last_episode(cur, mal_id) if finished else None
        cur.execute(
            "SELECT mal_id FROM aviev_title_pages WHERE slug=%s LIMIT 1",
            (slug,),
        )
        clash = cur.fetchone()
        if clash and int(clash[0]) != mal_id:
            slug = f"{slug}-{mal_id}"

        cur.execute(
            """INSERT INTO aviev_title_pages
                (mal_id, slug, title_ru, title_en, title_jp, synopsis,
                 poster_url, banner_url, year, kind, airing_status,
                 episodes_total, score, genres_json, studios,
                 snapshot_json, cached_at, fresh_until, publish_state)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 'live')
                ON DUPLICATE KEY UPDATE
                    slug=VALUES(slug),
                    title_ru=VALUES(title_ru),
                    title_en=VALUES(title_en),
                    title_jp=VALUES(title_jp),
                    synopsis=VALUES(synopsis),
                    poster_url=VALUES(poster_url),
                    banner_url=VALUES(banner_url),
                    year=VALUES(year),
                    kind=VALUES(kind),
                    airing_status=VALUES(airing_status),
                    episodes_total=VALUES(episodes_total),
                    score=VALUES(score),
                    genres_json=VALUES(genres_json),
                    studios=VALUES(studios),
                    snapshot_json=VALUES(snapshot_json),
                    cached_at=VALUES(cached_at),
                    fresh_until=VALUES(fresh_until)""",
            (
                mal_id,
                slug,
                (payload.get("title_ru") or "")[:500],
                (payload.get("title_en") or "")[:500],
                (payload.get("title_jp") or "")[:500],
                (payload.get("synopsis") or "")[:20000],
                (payload.get("poster_url") or "")[:500],
                (payload.get("banner_url") or "")[:500],
                payload.get("year"),
                (payload.get("kind") or "")[:24],
                (payload.get("airing_status") or "")[:24],
                payload.get("episodes_total"),
                payload.get("score"),
                json.dumps(payload.get("genres") or [], ensure_ascii=False),
                (payload.get("studios") or "")[:500],
                json.dumps(payload.get("snapshot") or {}, ensure_ascii=False) if payload.get("snapshot") else None,
                now,
                fresh_until,
            ),
        )
        total = int(payload.get("episodes_total") or 0)
        if finished and total and before != total:  # тайтл впервые известен как вышедший — или сменилось число серий
            found = title_completion.title_finished(conn, payload, total, now)
        conn.commit()
    if found:
        title_completion.announce(*found)
    return {"mal_id": mal_id, "slug": slug, "cached_at": now.isoformat(), "fresh_until": fresh_until.isoformat()}


# ---------- для панели Anime Social ----------
def forget(mal_id: int) -> None:
    """Сбросить страницу тайтла: следующий заход заново возьмёт его из каталога (кнопка «Сбросить кеш» в панели)."""
    with connect() as conn:
        cur = conn.cursor()
        cur.execute("DELETE FROM aviev_title_pages WHERE mal_id = %s", (mal_id,))
        conn.commit()
