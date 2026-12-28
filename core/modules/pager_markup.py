"""
Пейджер раздела каталога на сервере — та же разметка, что renderPager страницы (js/app/pager.js).

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
from __future__ import annotations


def _button(kind: str, label: str, target: int, *, current: bool = False, disabled: bool = False,
            icon: str = "") -> str:
    """Кнопка пейджера: ссылка на страницу target раздела kind, у первой — без page; выключенная — не ссылка."""
    tag = "span" if disabled else "a"
    classes = ("ed-btn ed-btn--sm pager-btn " + ("ed-btn--secondary" if current else "ed-btn--ghost")
               + (" is-disabled" if disabled else ""))
    attrs = f' aria-label="{label}" title="{label}"' if icon else ""
    attrs += ' aria-current="page"' if current else ""
    attrs += ' aria-disabled="true"' if disabled else f' href="/{kind}' + (f"?page={target}" if target > 1 else "") + '"'
    text = f'<i class="fas {icon}" aria-hidden="true"></i>' if icon else label
    return f'<{tag} class="{classes}"{attrs}>{text}</{tag}>'


def pager(kind: str, page: int, last: int) -> str:
    """«Назад», первая, последняя и по две по сторонам от page с многоточием на пропусках, «вперёд»; страница одна —
    пусто."""
    if last <= 1:
        return ""
    out = [_button(kind, "Предыдущая страница", page - 1, disabled=page <= 1, icon="fa-chevron-left")]
    previous = 0
    for n in sorted(n for n in {1, last, page, page - 1, page + 1, page - 2, page + 2} if 1 <= n <= last):
        if n - previous > 1:
            out.append('<span class="pager-dots">…</span>')
        out.append(_button(kind, str(n), n, current=n == page))
        previous = n
    out.append(_button(kind, "Следующая страница", page + 1, disabled=page >= last, icon="fa-chevron-right"))
    return "".join(out)
