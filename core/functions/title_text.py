"""
Русские тексты тайтла на сервере: вид и жанры по-русски, число серий с окончанием, текст Shikimori без BB-кодов и
фраза из фактов — описание для поисковиков, когда русского описания нет.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Слова — те же, что у страницы (design/EDDAS/js/app/text.js): KINDS — TYPE_RU, GENRES — копия GENRE_RU (источник —
там: правится вместе), очистка — как cleanBBCode, кириллица — как hasCyrillic. Модуль-лист: из core/modules ничего
не берёт; его зовут title_cache (описание в кеш), title_render (описание в head) и share_card (метки и описание).
"""
from __future__ import annotations

import re
from typing import Any

# Вид тайтла по-русски — TYPE_RU страницы
KINDS = {"TV": "ТВ-сериал", "Movie": "Фильм", "OVA": "OVA", "ONA": "ONA", "Special": "Спешл", "Music": "Клип",
         "TV Special": "ТВ-спешл", "PV": "Промо", "CM": "Реклама"}
# Статус показа по-русски — STATUS_RU страницы (js/app/text.js)
STATUSES = {"Finished Airing": "Вышло", "Currently Airing": "Онгоинг", "Not yet aired": "Анонс",
            "On Hiatus": "На паузе", "Discontinued": "Прекращён"}
# Жанры Jikan по-русски — копия GENRE_RU страницы (js/app/text.js); источник там, правится вместе
GENRES = {
    "Action": "Экшен", "Adventure": "Приключения", "Cars": "Гонки", "Comedy": "Комедия", "Dementia": "Безумие",
    "Demons": "Демоны", "Drama": "Драма", "Ecchi": "Этти", "Fantasy": "Фэнтези", "Game": "Игры", "Harem": "Гарем",
    "Historical": "Исторический", "Horror": "Ужасы", "Josei": "Дзёсэй", "Kids": "Детское", "Magic": "Магия",
    "Martial Arts": "Боевые искусства", "Mecha": "Меха", "Military": "Военная тематика", "Music": "Музыка",
    "Mystery": "Детектив", "Parody": "Пародия", "Police": "Полицейские", "Psychological": "Психология",
    "Romance": "Романтика", "Samurai": "Самураи", "School": "Школьная жизнь", "Sci-Fi": "Фантастика",
    "Seinen": "Сэйнэн", "Shoujo": "Сёдзё", "Shounen": "Сёнэн", "Slice of Life": "Повседневность", "Space": "Космос",
    "Sports": "Спорт", "Super Power": "Суперспособности", "Supernatural": "Сверхъестественное",
    "Thriller": "Триллер", "Vampire": "Вампиры", "Award Winning": "Награда", "Gourmet": "Кулинария",
    "Suspense": "Саспенс", "Avant Garde": "Авангард", "Boys Love": "Сёнэн-ай", "Girls Love": "Юри",
    "Isekai": "Исэкай", "Mythology": "Мифология", "Time Travel": "Путешествия во времени",
    "Reincarnation": "Реинкарнация", "Gag Humor": "Гэг-юмор", "Survival": "Выживание", "Detective": "Детективы",
    "Workplace": "Работа", "Video Game": "Видеоигры", "Adult Cast": "Взрослый каст", "Idols (Female)": "Айдолы",
    "Idols (Male)": "Айдолы (муж.)", "Love Polygon": "Любовный многоугольник", "Medical": "Медицина",
    "Otaku Culture": "Отаку-культура", "Performing Arts": "Искусства", "Pets": "Питомцы", "Racing": "Гонки",
    "Reverse Harem": "Обратный гарем", "Romantic Subtext": "Романтический подтекст",
    "Team Sports": "Командный спорт", "Visual Arts": "Изобразительные искусства",
    "Anthropomorphic": "Антропоморфизм", "CGDCT": "Милые девушки", "Childcare": "Забота о детях",
    "Combat Sports": "Единоборства", "Crossdressing": "Переодевание", "Delinquents": "Хулиганы",
    "Educational": "Образовательное", "Gore": "Жестокость", "High Stakes Game": "Игра на выживание",
    "Iyashikei": "Иясикэй", "Love Status Quo": "Любовь без перемен", "Magical Sex Shift": "Смена пола",
    "Mahou Shoujo": "Махо-сёдзё", "Organized Crime": "Организованная преступность", "Showbiz": "Шоу-бизнес",
    "Strategy Game": "Стратегические игры", "Urban Fantasy": "Городское фэнтези", "Villainess": "Злодейка",
    "Erotica": "Эротика", "Hentai": "Хентай",
}
# BB-коды Shikimori, которые убирает страница (cleanBBCode): текст внутри остаётся
_BB = re.compile(r"\[/?(b|i|u|s|url[^\]]*|character[^\]]*|anime[^\]]*|manga[^\]]*|ranobe[^\]]*|person[^\]]*"
                 r"|studio[^\]]*|spoiler[^\]]*)\]", re.IGNORECASE)
_CYRILLIC = re.compile("[\u0400-\u04ff]")
# Японское написание имени в квадратных скобках внутри русского текста Shikimori: «Хокагэ [波風ミナト]»
_KANA_NOTE = re.compile("[ \t]*\\[[\u3005\u3006\u3040-\u30ff\u3400-\u9fff\u3000 ]+\\]")


def has_cyrillic(text: Any) -> bool:
    """Есть ли в строке кириллица (как hasCyrillic страницы); не строка — нет."""
    return isinstance(text, str) and bool(_CYRILLIC.search(text))


def without_kana_notes(text: str) -> str:
    """Текст без японского написания в квадратных скобках (как cleanBBCode страницы)."""
    return _KANA_NOTE.sub("", text)


def clean_shiki(raw: Any) -> str:
    """Текст Shikimori без BB-кодов, как cleanBBCode страницы: теги из _BB убраны, текст внутри остаётся, прочие теги —
    как есть; вики-ссылки [[…]] и [[…|…]] — словами; [br] — перевод строки. Не строка — пусто."""
    if not isinstance(raw, str):
        return ""
    text = re.sub(r"\[\[([^\]|]+)\|([^\]]+)\]\]", r"\2", _BB.sub("", raw))
    text = re.sub(r"\[\[([^\]]+)\]\]", r"\1", text)
    return without_kana_notes(re.sub(r"\[br\]", "\n", text, flags=re.IGNORECASE)).strip()


def russian_description(raw: Any) -> str:
    """Описание Shikimori без BB-кодов, если в нём есть кириллица; иначе пусто."""
    text = clean_shiki(raw)
    return text if has_cyrillic(text) else ""


def head_text(text: str, limit: int = 160) -> str:
    """Текст для meta description и og:description: в одну строку, длиннее limit знаков — обрезан с «…»."""
    line = " ".join(text.split())
    return line[:limit] + ("…" if len(line) > limit else "")


def episodes(n: int) -> str:
    """«1 серия», «2 серии», «5 серий»: 1 и 21 — «серия», 2–4 и 22–24 — «серии», 11–14 и прочие — «серий»."""
    one, few = n % 10 == 1 and n % 100 != 11, 2 <= n % 10 <= 4 and not 12 <= n % 100 <= 14
    return f"{n} {'серия' if one else 'серии' if few else 'серий'}"


def _inner(word: str) -> str:
    """Слово внутри фразы: первая буква строчная, кроме сокращений (вторая буква заглавная: ТВ-сериал, OVA)."""
    return word if len(word) < 2 or word[1].isupper() else word[0].lower() + word[1:]


def facts_phrase(name: str, info: dict[str, Any]) -> str:
    """Описание из фактов тайтла, когда русского описания нет: «Сага о Винланде — ТВ-сериал 2019 года, 24 серии.
    Экшен, приключения, драма. Студия Wit Studio. Смотреть онлайн.» Вида нет в KINDS — «аниме»; нет года, серий (у
    фильма их нет), жанров с русским именем или студии — эта часть выпадает."""
    kind = str(info.get("kind") or "").strip()
    head = f"{name} — {_inner(KINDS[kind]) if kind in KINDS else 'аниме'}"
    year, total = info.get("year"), info.get("episodes_total")
    if year and str(year).isdigit():
        head += f" {year} года"
    if type(total) is int and total > 0 and kind != "Movie":
        head += f", {episodes(total)}"
    parts = [head + "."]
    genres = list(dict.fromkeys(GENRES[g] for g in info.get("genres") or [] if isinstance(g, str) and g in GENRES))
    if genres:
        parts.append(", ".join([genres[0], *map(_inner, genres[1:])]) + ".")
    studios = str(info.get("studios") or "").strip()
    if studios:
        parts.append(f"{'Студии' if ',' in studios else 'Студия'} {studios}.")
    return " ".join([*parts, "Смотреть онлайн."])
