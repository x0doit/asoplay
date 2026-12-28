"""
Сторож рефакторинга: живой сервер отвечает на настоящие запросы так же, как до шага.

Автор: Чепела Даниэль Максимович.

Набор GET-запросов к запущенному AsoPlay (127.0.0.1:8787) — гостем, временным пользователем и администратором
панели (подпись по контракту админ-API, секрет из .env), вместе с ответами-ошибками: 401, 404, 405, 422.
Сравниваются код ответа, нужные заголовки и тело. Тело JSON сравнивается по значениям, HTML и текст — по хешу,
а ответы с чужими или растущими данными (DATA: MAL и Shikimori, карта сайта, журнал и сводка панели) — по строению.
Изменчивое (время сервера, аптайм, задержки источников) находится само: --save прогоняет набор дважды подряд
и помечает всё, что разошлось. Так шаги проверяет и движок Anime Social (сверка ответов «до/после»).

Пользователь — временный аккаунт проверки с заранее заданными данными (core/tests/temp_account.py): создаётся прямо
в базе и удаляется после прогона; первый вопрос о нём — не раньше ALIAS_TTL + 1 с (core/classes/accounts.py), иначе
сервер отдал бы по alias аккаунт прошлого прогона. Связи с соцсетью у него нет, и живой сервер закрывает его сессию:
кроме /auth/me, его спрашивает приложение в процессе сторожа с подменой «кто вошёл» (responses_user.py). Админ —
несуществующий id 999999999: панель проверяет только подпись, а запросы — одно чтение. От имени настоящих людей
проверка не действует, запросов на запись нет.
База снимается в начале шага. Окна календарей активности идут от сегодня: их даты и дни помечены (PROCESS_STATE).
Что спрашивается и чем засеян временный аккаунт — tools/guard/responses_cases.py.

    python -B tools/guard/responses.py --save   записать базу (baseline/responses.json); сервер должен работать
    python -B tools/guard/responses.py          сравнить; выход 1 — если ответ изменился
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import re
import sys
import time
from pathlib import Path

import httpx
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))  # только для инструмента: временный аккаунт и подключение к базе — из кода приложения
sys.path.insert(0, str(Path(__file__).resolve().parent))  # только для инструмента: соседние части сторожа
from responses_user import temp_user  # noqa: E402 — первым: грузит .env до настроек приложения, как core.py
from core.classes.accounts import ALIAS_TTL  # noqa: E402
from responses_cases import ADMIN, DATA, GUEST, PROCESS_STATE, UNSIGNED, USER  # noqa: E402

BASE = Path(__file__).with_name("baseline") / "responses.json"
SITE = "http://127.0.0.1:8787"
ADMIN_ID = 999999999  # такого человека нет: подпись панели проверяется без базы
HEADERS = ("content-type", "cache-control", "location", "x-robots-tag", "content-security-policy", "retry-after")
# Параметры адреса, которые меняются при каждом запросе (PKCE в /auth/as/start)
VOLATILE_QUERY = re.compile(r"((?:state|code_challenge|nonce)=)[^&]+")


def _admin_headers(secret: bytes, method: str, path: str) -> dict[str, str]:
    """Подпись по контракту: HMAC-SHA256(secret, ts\\nMETHOD\\npath?query\\nadmin_user\\nbody)."""
    ts = str(int(time.time()))
    message = f"{ts}\n{method}\n{path}\n{ADMIN_ID}\n".encode("utf-8")
    digest = hmac.new(secret, message, hashlib.sha256).hexdigest()
    return {"X-AsoPlay-Admin": f"{ts}.{digest}", "X-AsoPlay-Admin-User": str(ADMIN_ID)}


def _shape(value):
    """Строение JSON: ключи словарей на всех уровнях, вместо значений и списков — метки."""
    if isinstance(value, dict):
        return {k: _shape(v) for k, v in value.items()}
    return "list" if isinstance(value, list) else "value"


def _sitemap(text: str) -> dict:
    """Строение карты сайта: виды адресов (страница тайтла — одним видом) и теги, без числа тайтлов."""
    locs = re.findall(r"<loc>([^<]+)</loc>", text)
    kinds = {re.sub(r"/anime/\d+-[^/]+/", "/anime/{id}-{slug}/", re.sub(r"^https?://[^/]+", "", loc)) for loc in locs}
    return {"kinds": sorted(kinds), "tags": sorted(set(re.findall(r"<(\w+)[ >]", text)))}


def _record(resp: httpx.Response, key: str = "") -> dict:
    """Код, нужные заголовки и тело: JSON — значением, остальное — хешем и длиной; ответы из DATA — строением."""
    headers = {k: resp.headers[k] for k in HEADERS if k in resp.headers}
    if "location" in headers:
        headers["location"] = VOLATILE_QUERY.sub(r"\1…", headers["location"])
    out = {"status": resp.status_code, "headers": headers}
    if key in DATA and "xml" in resp.headers.get("content-type", ""):
        out["sitemap"] = _sitemap(resp.text)
        return out
    if "json" in resp.headers.get("content-type", ""):
        try:
            body = resp.json()
            out["json"] = _shape(body) if key in DATA else body
            return out
        except ValueError:
            pass
    out["sha256"] = hashlib.sha256(resp.content).hexdigest()
    out["bytes"] = len(resp.content)
    return out


def run() -> dict[str, dict]:
    """Один прогон всего набора."""
    logging.disable(logging.CRITICAL)  # подключение к базе из кода приложения не шумит в выводе сторожа
    secret = (dotenv_values(ROOT / ".env").get("AV_ADMIN_SECRET") or "").strip().encode("utf-8")
    out: dict[str, dict] = {}
    with httpx.Client(base_url=SITE, follow_redirects=False, timeout=60) as client, temp_user(client) as ask:
        time.sleep(ALIAS_TTL + 1)  # alias прошлого прогона в памяти сервера устарел: профиль спросится заново
        for path in GUEST:
            out[f"guest GET {path}"] = _record(client.get(path), f"guest GET {path}")
        for path in USER:  # /auth/me — живому серверу, прочие — приложению сторожа (responses_user.py)
            out[f"user GET {path}"] = _record(ask(path))
        for path in ADMIN:  # ключ — для DATA: журнал и сводка панели сравниваются строением
            key = f"admin GET {path}"
            out[key] = _record(client.get(path, headers=_admin_headers(secret, "GET", path)), key)
        for method, path in UNSIGNED:
            out[f"unsigned {method} {path}"] = _record(client.request(method, path))
    return out


def _leaves(value):
    """Все значения под узлом заменены меткой, ключи и длины списков — как были."""
    if isinstance(value, dict):
        return {k: _leaves(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_leaves(v) for v in value]
    return "<процесс>"


def _process(value, path: str):
    """Спрятать состояние процесса по пути вида a.b[].c (пустой путь — всё тело)."""
    if not path:
        return _leaves(value)
    head, _, rest = path.partition(".")
    each = head.endswith("[]")
    key = head[:-2] if each else head
    if not isinstance(value, dict) or key not in value:
        return value
    inner = value[key]
    if each and isinstance(inner, list):
        return {**value, key: [_process(item, rest) for item in inner]}
    return {**value, key: _process(inner, rest)}


def _without_process(key: str, record: dict) -> dict:
    """Запись ответа без состояния процесса (для запросов из PROCESS_STATE)."""
    if key not in PROCESS_STATE or "json" not in record:
        return record
    body = record["json"]
    for path in PROCESS_STATE[key]:
        body = _process(body, path)
    return {**record, "json": body}


def _mask(a, b):
    """Где два прогона разошлись — «<изменчиво>»; остальное — как в первом."""
    if isinstance(a, dict) and isinstance(b, dict) and a.keys() == b.keys():
        return {k: _mask(a[k], b[k]) for k in a}
    if isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
        return [_mask(x, y) for x, y in zip(a, b)]
    return a if a == b else "<изменчиво>"


def _apply(base, now):
    """Наложить маску базы на новый ответ: изменчивые места не сравниваются."""
    if base == "<изменчиво>":
        return "<изменчиво>"
    if isinstance(base, dict) and isinstance(now, dict):
        return {k: _apply(base[k], now[k]) if k in base else now[k] for k in now}
    if isinstance(base, list) and isinstance(now, list) and len(base) == len(now):
        return [_apply(x, y) for x, y in zip(base, now)]
    return now


def main(argv: list[str]) -> int:
    """--save — два прогона и база с маской изменчивого; без флага — сравнить."""
    if "--save" in argv:
        first = run()
        time.sleep(2)
        second = run()
        base = {key: _without_process(key, _mask(first[key], second[key])) for key in first}
        BASE.write_text(json.dumps(base, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8", newline="\n")
        volatile = [k for k in base if "<изменчиво>" in json.dumps(base[k], ensure_ascii=False)]
        print(f"responses saved: {len(base)} requests, volatile parts in {len(volatile)}: {', '.join(volatile)}")
        return 0
    if not BASE.is_file():
        print("responses: нет базы tools/guard/baseline/responses.json — снимите её через --save на коде до шага")
        return 1
    base = json.loads(BASE.read_text(encoding="utf-8"))
    now = run()
    changed = []
    for key in sorted(set(base) | set(now)):
        a = _without_process(key, base[key]) if key in base else None
        b = _without_process(key, _apply(base[key], now[key])) if key in now and key in base else now.get(key)
        if a != b:
            changed.append(key)
            print(f"== ИЗМЕНИЛСЯ ОТВЕТ: {key}")
            print("   было ", json.dumps(a, ensure_ascii=False, sort_keys=True)[:600])
            print("   стало", json.dumps(b, ensure_ascii=False, sort_keys=True)[:600])
    print(f"responses: {len(now)} requests, {len(changed)} changed")
    return 1 if changed else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
