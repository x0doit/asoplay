"""
Запуск проверок ядра: все разделы или названные, каждый файл — в своём процессе.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).

Раздел выполняется как python -m core.tests.test_{раздел} из корня проекта. Корень кладётся в путь импорта явно:
встраиваемый Python (OSPanel, python313._pth) не добавляет туда текущую папку даже для -m.

    python -B core/tests/run.py                         все разделы
    python -B core/tests/run.py admin_api presence      только эти

Раздел дольше SECTION_TIMEOUT секунд снимается вместе с потомками и считается проваленным («FAILED: висит»).
На Windows раздел идёт в своём объекте задания (job object): процесс создаётся приостановленным, кладётся в задание и
только потом пускается — всё, что он породит, в задании с первой команды. Снимается всё задание (TerminateJobObject),
с потомками, чей родитель уже вышел; номера процессов не участвуют. Задание закрывается после раздела, и
KILL_ON_JOB_CLOSE снимает всё, что раздел оставил, — и всё задание, если снят сам run.py.
"""
from __future__ import annotations

import contextlib
import os
import re
import signal
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
SECTION_TIMEOUT = 600  # раздел дольше — висит: его процесс снимается, раздел — провал
# То же, что python -m <модуль> из корня; аргументы запуска unittest не достаются
CHILD = ("import runpy, sys; root, name = sys.argv[1:]; del sys.argv[1:]; sys.path.insert(0, root); "
         "runpy.run_module(name, run_name='__main__', alter_sys=True)")

if os.name == "nt":
    import ctypes
    from ctypes import wintypes

    _k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _k32.CreateJobObjectW.restype = wintypes.HANDLE
    _k32.CreateJobObjectW.argtypes = (ctypes.c_void_p, wintypes.LPCWSTR)
    _k32.SetInformationJobObject.argtypes = (wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
    _k32.AssignProcessToJobObject.argtypes = (wintypes.HANDLE, wintypes.HANDLE)
    _k32.TerminateJobObject.argtypes = (wintypes.HANDLE, wintypes.UINT)
    _k32.CloseHandle.argtypes = (wintypes.HANDLE,)
    _resume = ctypes.WinDLL("ntdll").NtResumeProcess  # все потоки процесса; хэндл потока Popen закрывает сразу
    _resume.argtypes = (wintypes.HANDLE,)
    _resume.restype = ctypes.c_long
    _CREATE_SUSPENDED = 0x4
    _EXTENDED_LIMITS = 9  # JobObjectExtendedLimitInformation
    _KILL_ON_JOB_CLOSE = 0x2000

    class _Limits(ctypes.Structure):
        """JOBOBJECT_EXTENDED_LIMIT_INFORMATION (Basic, IoInfo, четыре SIZE_T); задаётся только LimitFlags."""
        _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                    ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                    ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                    ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD),
                    ("SchedulingClass", wintypes.DWORD), ("IoInfo", ctypes.c_uint64 * 6),
                    ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                    ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]

    def _check(ok: object, call: str) -> None:
        """Вызов Windows не удался — исключение с его ошибкой."""
        if not ok:
            raise OSError(f"{call}: {ctypes.WinError(ctypes.get_last_error())}")


def sections(names: list[str]) -> list[str]:
    """Модули проверок: названные или все test_*.py по алфавиту."""
    found = sorted(p.stem for p in HERE.glob("test_*.py"))
    wanted = [n if n.startswith("test_") else f"test_{n}" for n in names] or found
    missing = [n for n in wanted if n not in found]
    if missing:
        raise SystemExit(f"нет таких разделов: {', '.join(missing)}")
    return wanted


def _start(argv: list[str], **kwargs) -> tuple[subprocess.Popen, int | None]:
    """Процесс раздела и хэндл его задания. Windows: приостановленный процесс — в новое задание с KILL_ON_JOB_CLOSE,
    потом пуск; не вышло — процесс снят, не сделав ни одной команды, и исключение: без задания раздел не идёт.
    Иначе — своя сессия (группа для killpg), задания нет."""
    if os.name != "nt":
        return subprocess.Popen(argv, start_new_session=True, **kwargs), None
    job = _k32.CreateJobObjectW(None, None)
    _check(job, "CreateJobObject")
    try:
        limits = _Limits(LimitFlags=_KILL_ON_JOB_CLOSE)
        _check(_k32.SetInformationJobObject(job, _EXTENDED_LIMITS, ctypes.byref(limits), ctypes.sizeof(limits)),
               "SetInformationJobObject")
        proc = subprocess.Popen(argv, creationflags=_CREATE_SUSPENDED, **kwargs)
        try:
            _check(_k32.AssignProcessToJobObject(job, int(proc._handle)), "AssignProcessToJobObject")
            status = _resume(int(proc._handle))
            _check(status == 0, f"NtResumeProcess (NTSTATUS {status & 0xFFFFFFFF:#010x})")
        except BaseException:
            proc.kill()  # TerminateProcess по хэндлу процесса
            proc.communicate()
            raise
    except BaseException:
        _k32.CloseHandle(job)
        raise
    return proc, job


def _kill(proc: subprocess.Popen, job: int | None) -> None:
    """Снять раздел вместе с потомками: на Windows — всё его задание, иначе — всю группу процессов."""
    if job is not None:
        _check(_k32.TerminateJobObject(job, 1), "TerminateJobObject")
    else:
        with contextlib.suppress(ProcessLookupError):  # раздел мог выйти сам между сроком и снятием
            os.killpg(proc.pid, signal.SIGKILL)


def run(name: str) -> tuple[bool, int]:
    """Прогнать один раздел; итог — строкой «раздел: OK, проверок: N», при сбое — весь вывод. Раздел дольше
    SECTION_TIMEOUT — «FAILED: висит»: зависание (скажем, цикл событий встал) — провал раздела, а не всего прогона."""
    proc, job = _start([sys.executable, "-B", "-c", CHILD, str(ROOT), f"core.tests.{name}"], cwd=ROOT,
                       env=dict(os.environ, PYTHONIOENCODING="utf-8"), stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    try:
        stdout, stderr = proc.communicate(timeout=SECTION_TIMEOUT)
    except subprocess.TimeoutExpired:
        _kill(proc, job)
        stdout, stderr = proc.communicate()
        print(((stdout or "") + (stderr or "")).rstrip()[-4000:])
        print(f"{name}: FAILED: висит дольше {SECTION_TIMEOUT} с, проверок: 0")
        return False, 0
    except BaseException:  # Ctrl+C: раздел в своей сессии SIGINT не получил — снять, а не оставить доживать сиротой
        _kill(proc, job)
        raise
    finally:
        if job is not None:  # KILL_ON_JOB_CLOSE: то, что раздел оставил после себя, снимается
            _k32.CloseHandle(job)
    out = (stdout + stderr).rstrip()
    ran = re.search(r"^Ran (\d+) tests?", out, re.M)
    count = int(ran.group(1)) if ran else 0
    # Слово итога — по коду выхода; строка unittest с ним («OK (skipped=1)») — последняя такая, а не последняя
    # вообще: после итога бывают строки при выходе (gc_watch: «GC generation 2 took … ms»)
    word = "FAILED" if proc.returncode else "OK"
    said = re.findall(rf"^{word}\b.*", out, re.M)
    if proc.returncode:
        print(out)
    print(f"{name}: {said[-1] if said else word}, проверок: {count}")
    return proc.returncode == 0, count


def main(argv: list[str]) -> int:
    """Прогнать разделы; выход 1 — если хоть один упал."""
    # В файл или пайп Windows пишет в кодировке системы (cp1251) — кириллица ломается; вывод всегда в UTF-8
    sys.stdout.reconfigure(encoding="utf-8")
    names = sections(argv)
    results = [run(name) for name in names]
    if len(names) > 1:
        passed = sum(ok for ok, _ in results)
        print(f"tests: {passed}/{len(names)} разделов, проверок: {sum(n for _, n in results)}")
    return 0 if all(ok for ok, _ in results) else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
