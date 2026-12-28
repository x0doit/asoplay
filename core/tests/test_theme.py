"""
Тема EDDAS (core/functions/theme.py, сборка — theme_build.py) на теме во временной папке: версия файла — по содержимому,
набор CSS — по порядку манифеста, ленивый модуль — в importmap без modulepreload; сбой пересборки — последняя удачная
сборка и одна строка ERROR на поколение, без удачной — исключение; файл, пропавший между обходом и stat, пропускается;
сборка, начатая до смены поколения, в новое не попадает. Маршруты — core/tests/test_theme_routes.py.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import os
import re
import shutil
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from core.functions import theme, theme_build


def fresh_state():
    """Состояние темы с чистого листа: без поколения, наборов, оболочки и сбоев."""
    return {"at": 0.0, "sig": None, "texts": {}, "bundles": {}, "build": None, "failed": {}}


class ThemeFiles(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir, True)
        for item in (patch.object(theme, "THEME", self.dir), patch.object(theme, "_state", fresh_state()),
                     patch.object(theme, "_hashes", {}), patch.object(theme, "_last_good", {})):
            item.start()
            self.addCleanup(item.stop)

    def write(self, rel, text):
        """Файл темы во временной папке."""
        path = self.dir / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")
        return path

    def site(self):
        """Тема с набором site из двух файлов и оболочкой, которая на него ссылается."""
        self.write("css/a.css", ".a { color: red; }\n")
        self.write("css/b.css", ".b { color: blue; }\n")
        self.write("assets.json", json.dumps({"css": {"site": ["css/a.css", "css/b.css"]}, "js": {}}))
        self.write("index.html", '<link rel="stylesheet" href="{asset:css/site}" />')

    def next_generation(self):
        """«Прошло FRESH_FOR секунд»: следующий вызов сверит тему с диском."""
        theme._state["at"] -= theme.FRESH_FOR + 1

    def test_a_changed_byte_changes_the_version_and_the_address(self):
        path = self.write("js/a.js", "export const a = 1;\n")
        before = theme.file_url("js/a.js")
        self.assertRegex(before, r"^/design/EDDAS/js/a\.js\?v=[0-9a-f]{12}$")
        path.write_text("export const a = 2;\n", encoding="utf-8")
        os.utime(path, ns=(time.time_ns(), time.time_ns() + 10**9))  # тот же размер — новое время изменения
        self.assertNotEqual(theme.file_url("js/a.js"), before)
        self.assertEqual(theme.file_url("js/nosuch.js"), "/design/EDDAS/js/nosuch.js")  # файла нет — без версии

    def test_the_bundle_keeps_the_manifest_order_and_skips_a_missing_optional_file(self):
        self.write("css/a.css", ".a { background: url(../img/x.png); }\n")
        self.write("css/b.css", ".b { color: red; }\n")
        self.write("img/x.png", "png")
        self.write("assets.json", json.dumps({"css": {"site": ["css/b.css", "css/a.css",
                                                               {"file": "css/c.css", "optional": True}]}, "js": {}}))
        with self.assertLogs("asoplay.theme", "WARNING") as logs:
            key, body = theme.css_bundle("site")
        self.assertEqual(re.findall(r"^/\* (css/\S+) \*/", body, re.M), ["css/b.css", "css/a.css"])
        self.assertIn(f'url("{theme.file_url("img/x.png")}")', body)  # url() — адрес темы с версией
        self.assertIn("goes without css/c.css", logs.output[0])
        self.assertRegex(key, r"^[0-9a-f]{12}$")
        with self.assertRaises(theme.UnknownBundle):
            theme.css_bundle("nosuch")

    def test_a_lazy_module_is_mapped_but_not_preloaded(self):
        self.write("js/app.js", 'import { b } from "./b.js";\nconst c = () => import("./c.js");\n')
        self.write("js/b.js", "export const b = 1;\n")
        self.write("js/c.js", 'import { d } from "./d.js";\nexport const c = d;\n')
        self.write("js/d.js", "export const d = 1;\n")
        self.assertEqual(theme_build.module_graph(theme.THEME, "js/app.js"),
                         (["js/app.js", "js/b.js"], ["js/c.js", "js/d.js"]))
        self.write("assets.json", json.dumps({"css": {}, "js": {"app": "js/app.js"}}))
        self.write("index.html", '<head>{modules:js/app}</head><script src="{asset:js/app}" type="module"></script>')
        shell = theme.shell()
        mapped = json.loads(re.search(r'<script type="importmap">(.*?)</script>', shell).group(1))["imports"]
        self.assertEqual(set(mapped), {f"/design/EDDAS/js/{n}.js" for n in ("app", "b", "c", "d")})
        self.assertEqual(re.findall(r'modulepreload" href="/design/EDDAS/js/(\w+)\.js', shell), ["app", "b"])
        self.assertIn(f'<script src="{theme.file_url("js/app.js")}" type="module">', shell)

    def test_a_failed_rebuild_serves_the_last_good_build_with_one_error_per_generation(self):
        self.site()
        good_shell, good_bundle = theme.shell(), theme.css_bundle("site")
        self.write("assets.json", '{"css": {"site": [')  # выкладка оборвалась посреди файла
        self.next_generation()
        with self.assertLogs("asoplay.theme", "ERROR") as logs:
            self.assertEqual((theme.shell(), theme.css_bundle("site")), (good_shell, good_bundle))
            self.next_generation()  # подпись та же — поколение то же: заново не собирается и не пишет
            self.assertEqual((theme.shell(), theme.css_bundle("site")), (good_shell, good_bundle))
        self.assertEqual(len(logs.records), 1)
        self.assertIn("Theme bundle site failed to build (JSONDecodeError", logs.output[0])
        (self.dir / "index.html").unlink()  # пропала сама оболочка — тоже последняя удачная
        self.next_generation()
        with self.assertLogs("asoplay.theme", "ERROR") as gone:
            self.assertEqual(theme.shell(), good_shell)
        self.assertIn("Theme text index.html failed to build (FileNotFoundError", gone.output[0])
        self.site()  # починили — новое поколение собирается заново, без старого
        self.write("css/b.css", ".b { color: green; }\n")
        self.next_generation()
        self.assertIn("color: green", theme.css_bundle("site")[1])

    def test_a_bundle_gone_from_the_manifest_keeps_its_last_good_build(self):
        self.site()
        good_shell, good_bundle = theme.shell(), theme.css_bundle("site")
        # Набор в манифесте переименовали, а оболочка ещё ссылается на прежнее имя
        self.write("assets.json", json.dumps({"css": {"main": ["css/a.css"]}, "js": {}}))
        self.next_generation()
        with self.assertLogs("asoplay.theme", "ERROR") as logs:
            for _ in range(3):
                self.assertEqual((theme.shell(), theme.css_bundle("site")), (good_shell, good_bundle))
        self.assertEqual(len(logs.records), 1)
        self.assertIn("Theme bundle site failed to build (UnknownBundle", logs.output[0])
        with self.assertNoLogs("asoplay.theme", "ERROR"), self.assertRaises(theme.UnknownBundle):
            theme.css_bundle("nosuch")  # набора не было — маршрут 404, без строки в журнале

    def test_with_no_good_build_the_failure_raises(self):
        self.site()
        self.write("assets.json", "{")
        with self.assertLogs("asoplay.theme", "ERROR") as logs:
            for _ in range(2):  # первый запуск после сломанного выпуска: 500 на каждый запрос, а не пустая страница
                with self.assertRaises(json.JSONDecodeError):
                    theme.shell()
        self.assertEqual(len(logs.records), 2)  # набор и оболочка — по строке на поколение, а не на запрос
        self.assertIn("no good build yet", logs.output[0])

    def test_a_file_gone_between_the_walk_and_its_stat_is_skipped(self):
        self.site()
        gone = self.write("css/tmp.rsync", "x")  # временный файл выкладки
        real_stat = Path.stat

        def flaky(path, *args, **kwargs):
            """stat временного файла — его уже нет."""
            if path == gone:
                raise FileNotFoundError(2, "No such file", str(path))
            return real_stat(path, *args, **kwargs)
        with patch.object(Path, "stat", flaky):
            sig = theme._signature()
        names = [rel for rel, _, _ in sig]
        self.assertNotIn("css/tmp.rsync", names)
        self.assertIn("css/a.css", names)

    def test_a_build_started_before_a_new_generation_does_not_stick(self):
        self.site()
        theme._refresh()
        real = theme._absolute_urls
        edited = []

        def deploy_meanwhile(css, base):
            """Пока набор собирается из прежних байтов, выкладка пишет новый файл, другой запрос сверяет тему и
            собирает новый набор — он заканчивает раньше первого."""
            if not edited:
                edited.append(base)
                self.write("css/a.css", ".a { color: purple; }\n")
                self.next_generation()
                theme._refresh()
                edited.append(theme.css_bundle("site"))
            return real(css, base)
        with patch.object(theme, "_absolute_urls", deploy_meanwhile):
            first = theme.css_bundle("site")
        self.assertIn("color: red", first[1])  # собран из прежних байтов — его получает тот, кто начал
        self.assertIn("color: purple", edited[1][1])
        self.assertIn("color: purple", theme.css_bundle("site")[1])  # в новом поколении — новый набор
        self.assertIn("color: purple", theme._last_good[("bundle", "site")][1])  # опоздавший старый — не «последний»


if __name__ == "__main__":
    unittest.main()
