"""stamp_assets must rewrite index.html when ONLY the JavaScript changes.

The stamper swaps the bundle on every run (new app.<hash>.js written, the old
one deleted), but the index.html rewrite used to be gated on the style/image
?v= substitutions changing something. A JS-only change therefore left the
page pointing at the deleted bundle and the live site's script load broke.
These tests pin the gate to "the finished page differs from disk".
"""
import re
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
pipeline_dir = REPO / "pipeline"
if str(pipeline_dir) not in sys.path:
    sys.path.insert(0, str(pipeline_dir))

import build


def bundle_ref(site):
    html = (site / "index.html").read_text(encoding="utf-8")
    m = re.search(r"js/(app\.[\w]+\.js)", html)
    return m.group(1) if m else None


class TestStampAssets(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp, True)
        site = self.tmp / "site"
        (site / "js").mkdir(parents=True)
        shutil.copy(REPO / "site" / "index.html", site / "index.html")
        shutil.copy(REPO / "site" / "style.css", site / "style.css")
        for name in build.JS_ORDER:
            shutil.copy(REPO / "site" / "js" / name, site / "js" / name)
        self.site = site

    def test_js_only_change_restamps_index(self):
        build.stamp_assets(root=self.tmp)
        first = bundle_ref(self.site)
        self.assertIsNotNone(first)
        self.assertTrue((self.site / "js" / first).exists())

        # A JS-only change: no stylesheet or image is touched. The probe is a
        # real statement, not a comment: the bundle ships minified, so a
        # comment-only edit produces byte-identical output and (correctly)
        # the same content hash.
        main_js = self.site / "js" / "main.js"
        main_js.write_text(main_js.read_text(encoding="utf-8") + "\nwindow.__stampProbe = 1;\n", encoding="utf-8")
        build.stamp_assets(root=self.tmp)

        second = bundle_ref(self.site)
        self.assertIsNotNone(second)
        self.assertNotEqual(first, second, "index.html still references the pre-change bundle")
        self.assertTrue((self.site / "js" / second).exists(), "referenced bundle is missing")
        self.assertFalse((self.site / "js" / first).exists(), "stale bundle was not cleaned up")

    def test_no_change_leaves_index_untouched(self):
        build.stamp_assets(root=self.tmp)
        page = self.site / "index.html"
        before = (page.read_text(encoding="utf-8"), page.stat().st_mtime_ns)
        build.stamp_assets(root=self.tmp)
        after = (page.read_text(encoding="utf-8"), page.stat().st_mtime_ns)
        self.assertEqual(before, after, "a no-op build rewrote index.html")


if __name__ == "__main__":
    unittest.main()
