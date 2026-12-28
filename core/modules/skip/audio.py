"""
Пропуск опенинга, фоновая задача: ffmpeg — звук окна с диска → отпечаток Chromaprint; временная папка.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

ffmpeg читает только файл с диска (-protocol_whitelist file), первую звуковую дорожку, и пишет сырые 32-битные числа
(-f chromaprint -fp_format raw; точка ≈ 0,124 с). Идёт отдельным процессом с низшим приоритетом (nice 19, где он
есть) не дольше LIMIT; срок и отмена задачи (замена процесса, остановка) — kill. ffmpeg нет — NoFfmpeg: очередь стоит до
перезапуска; ffmpeg не справился — Bad: попытка серии не удалась, источник тут ни при чём. Временная папка —
CACHE_DIR/skip: при старте задачи очищается (остатки прошлого процесса), у каждой серии — своя подпапка, после серии
удаляется.
"""
from __future__ import annotations

import asyncio
import contextlib
import shutil
import tempfile
from collections.abc import Iterator
from pathlib import Path

from core.config import config

LIMIT = 180.0  # с на один ffmpeg
PRINT_MAX = 1 << 20  # байт отпечатка окна: 720 с — около 23 КБ; больше — не он

ROOT = config.CACHE_DIR / "skip"


class NoFfmpeg(Exception):
    """ffmpeg не установлен: отпечатков не будет до перезапуска."""


class Bad(Exception):
    """ffmpeg кончился ошибкой, не уложился в срок или не дал отпечатка."""


def reset() -> None:
    """Пустая временная папка: остатки прошлого процесса — прочь."""
    shutil.rmtree(ROOT, ignore_errors=True)
    ROOT.mkdir(parents=True, exist_ok=True)


@contextlib.contextmanager
def episode_dir() -> Iterator[Path]:
    """Своя подпапка серии; после серии — удаляется, как бы она ни кончилась."""
    ROOT.mkdir(parents=True, exist_ok=True)
    path = Path(tempfile.mkdtemp(dir=ROOT))
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


def found() -> bool:
    """Есть ли ffmpeg."""
    return shutil.which("ffmpeg") is not None


async def fingerprint(source: Path, out: Path, *opts: str) -> bytes:
    """Отпечаток звука файла source (opts — перед входом: -t, -ss) через файл out: сырые байты. ffmpeg нет —
    NoFfmpeg; ошибка, срок или пустой отпечаток — Bad (без текста ffmpeg: в нём пути)."""
    exe = shutil.which("ffmpeg")
    if exe is None:
        raise NoFfmpeg()
    cmd = [exe, "-nostdin", "-hide_banner", "-loglevel", "error", "-protocol_whitelist", "file", *opts,
           "-i", str(source), "-map", "0:a:0", "-f", "chromaprint", "-fp_format", "raw", "-y", str(out)]
    nice = shutil.which("nice")
    if nice:
        cmd = [nice, "-n", "19", *cmd]
    proc = await asyncio.create_subprocess_exec(*cmd, stdin=asyncio.subprocess.DEVNULL,
                                                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL)
    try:
        code = await asyncio.wait_for(proc.wait(), LIMIT)
    except asyncio.TimeoutError:
        await _kill(proc)
        raise Bad(f"ffmpeg over {LIMIT:.0f} s") from None
    except BaseException:
        await _kill(proc)
        raise
    if code != 0:
        raise Bad(f"ffmpeg exit {code}")
    data = out.read_bytes() if out.exists() else b""
    if not data or len(data) % 4 or len(data) > PRINT_MAX:
        raise Bad("ffmpeg gave no fingerprint")
    return data


async def _kill(proc: asyncio.subprocess.Process) -> None:
    """Снять ffmpeg и дождаться его (не дольше 5 с)."""
    with contextlib.suppress(ProcessLookupError):
        proc.kill()
    with contextlib.suppress(Exception):
        await asyncio.wait_for(proc.wait(), 5)
