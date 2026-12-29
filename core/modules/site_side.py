"""
Страница сайта целиком (core/modules/site_pages.py): заголовок и сетка — текст колонкой, справа рисунок страницы,
карточка с главными кнопками и оглавление «На этой странице» со ссылками на другие страницы сайта; экраны AsoPlay
для «Что есть на сайте» на /about.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Раскладка — css/base/04-site-side.css: на компьютере справа рисунок, карточка и оглавление, оглавление остаётся на
месте при прокрутке; до 1023 px — рисунок, текст и карточка друг под другом, оглавления нет. Пункты оглавления —
заголовки h2 текста с id (якоря «#…», js/app/anchor.js). Картинки — design/EDDAS/img/pages/, адреса с версией файла
(theme.file_url). Рисунок — webp 1x и 2x и запасной PNG, на первом экране, поэтому без отложенной загрузки. Экраны —
webp 640 и 1280 px и запасной jpg 1280 px, с отложенной загрузкой; по нажатию — крупно (js/app/site-page.js).
Запасные PNG и jpg — для Safari 14 на macOS до 11, он webp не показывает. Размеры файлов — таблицами ниже, тест
сверяет их с файлами (core/tests/test_site_side.py).
"""
from __future__ import annotations

import html
import re

from core.functions import theme

IMG = "img/pages"
# Рисунок страницы: ширина и высота {страница}-1x.webp; {страница}-2x.webp вдвое больше, {страница}.png — в полтора раза
ART = {"about": (360, 267), "rules": (188, 270), "privacy": (250, 270), "copyright": (289, 270)}
# Экраны: файл screen-{имя}-{ширина}.webp и screen-{имя}.jpg, подпись. Первый — во всю ширину текста, другие — в ряд
SCREENS = (("title", "Страница тайтла"), ("home", "Главная: подборки и тренды"), ("catalog", "Каталог и фильтры"))
SCREEN_WIDTHS = (640, 1280)  # ширины webp; запасной jpg — 1280x800, все экраны 16:10
SCREEN_SIZES = ("(min-width: 1024px) 760px, calc(100vw - 48px)",
                "(min-width: 1024px) 374px, (min-width: 768px) 50vw, calc(100vw - 48px)")
# Страницы сайта в оглавлении, в порядке подвала
OTHERS = {"about": "О сайте", "rules": "Правила сайта", "privacy": "Политика конфиденциальности",
          "copyright": "Правообладателям"}
_HEAD = re.compile(r'<h2 id="([a-z][a-z-]*)">(.*?)</h2>', re.S)


def page(kind: str, title: str, body: str, card: str) -> str:
    """Разметка страницы kind для #outlet: заголовок title; текст body (HTML), рисунок, карточка card (HTML) и
    оглавление по заголовкам body."""
    return (f'<article class="page-stack site-page" data-ssr="page:{kind}">\n'
            f'<div class="page-head"><div class="page-head__text"><h1 class="page-head__title">{html.escape(title)}</h1>'
            f'</div></div>\n<div class="site-page__grid">\n{art_html(kind)}\n'
            f'<div class="ed-panel site-page__text"><div class="ed-panel__body site-page__body">\n{body}\n</div></div>\n'
            f'<div class="ed-panel site-card"><div class="ed-panel__body">\n{card}\n</div></div>\n'
            f'{toc_html(kind, body)}\n</div>\n</article>')


def art_html(kind: str) -> str:
    """Рисунок страницы kind в рамке 4:3: webp по плотности экрана, иначе PNG; украшение, alt пустой."""
    width, height = ART[kind]
    one, two = (theme.file_url(f"{IMG}/{kind}-{n}x.webp") for n in (1, 2))
    return (f'<div class="ed-panel site-art"><div class="site-art__frame"><div class="site-art__box"><picture>'
            f'<source type="image/webp" srcset="{one} 1x, {two} 2x">'
            f'<img src="{theme.file_url(f"{IMG}/{kind}.png")}" width="{width}" height="{height}" alt="" '
            f'decoding="async"></picture></div></div></div>')


def toc_html(kind: str, body: str) -> str:
    """Оглавление: заголовки h2 с id из body ссылками «#id» (их нет — без этой части) и другие страницы сайта."""
    heads = "".join(f'<li><a href="#{anchor}">{text}</a></li>' for anchor, text in _HEAD.findall(body))
    others = "".join(f'<li><a href="/{other}">{name}</a></li>' for other, name in OTHERS.items() if other != kind)
    here = f'<p class="site-card__title">На этой странице</p><ol class="site-toc__list">{heads}</ol>' if heads else ""
    return (f'<nav class="ed-panel site-toc" aria-label="Оглавление"><div class="ed-panel__body">{here}'
            f'<p class="site-card__title">Другие страницы</p><ul class="site-toc__list">{others}</ul></div></nav>')


def screens_html() -> str:
    """Экраны сайта кнопками: картинка (webp по ширине на экране, иначе jpg) и подпись; крупно — webp 1280 px."""
    items = []
    for i, (name, caption) in enumerate(SCREENS):
        small, big = (theme.file_url(f"{IMG}/screen-{name}-{width}.webp") for width in SCREEN_WIDTHS)
        items.append(
            f'<button type="button" class="site-shot{" site-shot--wide" if i == 0 else ""}" data-full="{big}">'
            f'<picture><source type="image/webp" srcset="{small} 640w, {big} 1280w" sizes="{SCREEN_SIZES[min(i, 1)]}">'
            f'<img src="{theme.file_url(f"{IMG}/screen-{name}.jpg")}" width="1280" height="800" alt="" loading="lazy" '
            f'decoding="async"></picture><span class="site-shot__caption">{caption}</span></button>')
    return f'<div class="site-shots">{"".join(items)}</div>'
