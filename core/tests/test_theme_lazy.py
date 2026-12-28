"""
Ленивые части темы (core/functions/theme_build.py: lazy_parts и таблица #av-lazy-parts в оболочке): цель import() → она
сама и её статические импорты, кроме статической части страницы, в порядке обнаружения; import() внутри части — своя
часть; modulepreload — по-прежнему только статическая часть. На настоящей теме: 20 модулей аккаунта (страницы входа,
списков, настроек, друзей, профиля, окна жалобы и импорта) в первую пачку не входят, а часть профиля и часть друзей —
ровно их замыкания (9 и 6 модулей): js/shared/lazy.js грузит каждую одной волной.

Автор: Чепела Даниэль Максимович.
AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
"""
import json
import re
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from core.functions import theme, theme_build
from core.tests.test_theme import fresh_state

ACCOUNT = "js/account/"
PROFILE = {"profile", "activity", "activity-format", "activity-grid", "activity-keys", "activity-recent",
           "profile-activity", "profile-lists", "live-activity"}
FRIENDS = {"friends-page", "friends-view", "friends-data", "friends-actions", "friend-panels", "login-page"}
LAZY_20 = PROFILE | (FRIENDS - {"login-page"}) | {
    "login-page", "continue", "my-lists", "settings", "report", "local-import"}


class LazyParts(unittest.TestCase):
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

    def test_a_part_is_its_static_closure_without_the_page_and_a_nested_import_is_its_own_part(self):
        self.write("js/app.js", 'import { b } from "./b.js";\nconst c = () => import("./c.js");\n')
        self.write("js/b.js", "export const b = 1;\n")
        self.write("js/c.js", 'import { b } from "./b.js";\nimport { d } from "./d.js";\nconst f = () => import("./f.js");\n')
        self.write("js/d.js", 'import { e } from "./e.js";\nexport const d = e;\n')
        self.write("js/e.js", "export const e = 1;\n")
        self.write("js/f.js", 'import { d } from "./d.js";\nexport const f = d;\n')
        static, dynamic = theme_build.module_graph(theme.THEME, "js/app.js")
        self.assertEqual(theme_build.lazy_parts(theme.THEME, static, dynamic),
                         {"js/c.js": ["js/c.js", "js/d.js", "js/e.js"], "js/f.js": ["js/f.js", "js/d.js", "js/e.js"]})
        self.write("assets.json", json.dumps({"css": {}, "js": {"app": "js/app.js"}}))
        self.write("index.html", "<head>{modules:js/app}</head>")
        shell = theme.shell()
        table = json.loads(re.search(r'<script type="application/json" id="av-lazy-parts">(.*?)</script>', shell).group(1))
        self.assertEqual(table, {f"/design/EDDAS/js/{t}.js": [theme.file_url(f"js/{m}.js") for m in part]
                                 for t, part in (("c", "cde"), ("f", "fde"))})
        self.assertEqual(re.findall(r'modulepreload" href="/design/EDDAS/js/(\w+)\.js', shell), ["app", "b"])


class RealTheme(unittest.TestCase):
    def test_account_pages_leave_the_first_burst_and_their_parts_are_their_closures(self):
        static, dynamic = theme_build.module_graph(theme.THEME, "js/app.js")
        names = lambda rels: {r[len(ACCOUNT):-3] for r in rels if r.startswith(ACCOUNT)}
        self.assertFalse(names(static) & LAZY_20, "a lazy account module is back in the first burst")
        self.assertLessEqual(LAZY_20, names(dynamic), "a lazy account module fell out of the importmap")
        parts = theme_build.lazy_parts(theme.THEME, static, dynamic)
        self.assertEqual(names(parts[ACCOUNT + "profile.js"]), PROFILE)
        self.assertEqual(names(parts[ACCOUNT + "friends-page.js"]), FRIENDS)
        self.assertEqual(parts[ACCOUNT + "profile.js"][0], ACCOUNT + "profile.js", "the part starts with its target")
        for target, part in parts.items():
            self.assertFalse(set(part) & set(static), f"{target}: a part repeats what the page already loaded")


if __name__ == "__main__":
    unittest.main()
