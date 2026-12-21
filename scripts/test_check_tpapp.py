#!/usr/bin/env python3
"""Tests for check_tpapp.py. Run: python3 -m unittest discover -s scripts -p 'test_*.py'"""

import os
import tempfile
import unittest
import zipfile

import check_tpapp as c

MANIFEST = """\
package_format_version: 1
id: io.example.demo
db_name: demo
uis:
  - name: live
    title: Live
    dir: web/live
"""


class CheckTpapp(unittest.TestCase):
    def pkg(self, files, manifest=MANIFEST, symlink=None):
        fd, path = tempfile.mkstemp(suffix=".tpapp")
        os.close(fd)
        self.addCleanup(os.remove, path)
        with zipfile.ZipFile(path, "w") as z:
            z.writestr("manifest.yaml", manifest)
            for name, body in files.items():
                z.writestr(name, body)
            if symlink:
                info = zipfile.ZipInfo(symlink)
                info.external_attr = 0o120777 << 16
                z.writestr(info, "target")
        return path

    def bad(self, text, *args, **kw):
        with self.assertRaises(c.Invalid) as cm:
            c.check_package(self.pkg(*args, **kw))
        self.assertIn(text, str(cm.exception))

    def test_ok(self):
        uis, warnings = c.check_package(self.pkg({"web/live/index.html": "<script type=module src=a.js></script>", "web/live/a.js": "1"}))
        self.assertEqual(warnings, [])
        self.assertEqual((uis[0]["file_count"], uis[0]["size_bytes"], uis[0]["entry"]), (2, 39, "index.html"))

    def test_no_uis_passes(self):
        self.assertEqual(c.check_package(self.pkg({}, manifest="package_format_version: 1\nid: x\ndb_name: x\n")), ([], []))

    def test_missing_entry(self):
        self.bad('entry file "index.html" not found in web/live', {"web/live/main.html": "x"})

    def test_dir_not_packaged(self):
        self.bad('directory "web/live" not found', {"web/other/index.html": "x"})

    def test_file_too_large(self):
        self.bad("limit is 8.0 MiB", {"web/live/index.html": "x", "web/live/big.bin": b"\0" * (c.MAX_FILE_BYTES + 1)})

    def test_bundle_too_large(self):
        files = {"web/live/index.html": "x"}
        files.update({f"web/live/{n}.bin": b"\0" * c.MAX_FILE_BYTES for n in range(5)})
        self.bad("limit is 32.0 MiB", files)

    def test_bad_file_name(self):
        self.bad("characters outside", {"web/live/index.html": "x", "web/live/my file.js": "x"})

    def test_symlink(self):
        self.bad("is a symlink", {"web/live/index.html": "x"}, symlink="web/live/link.js")

    def test_manifest_rules(self):
        for bad, text in [
            (MANIFEST.replace("name: live", "name: Live"), "ui name"),
            (MANIFEST.replace("dir: web/live", "dir: ../live"), "must be a relative path"),
            (MANIFEST.replace("id: io.example.demo", "id: io.example/demo"), "cannot be used in a URL"),
            (MANIFEST + "    icon: nope\n", "invalid icon"),
            (MANIFEST + "  - name: live\n    dir: web/live\n", "duplicate ui name"),
        ]:
            self.bad(text, {"web/live/index.html": "x"}, manifest=bad)

    def test_policy_warnings(self):
        html = '<link href="https://fonts.example.com/a.css" rel=stylesheet><script>go()</script><button onclick="go()">x</button>'
        _, warnings = c.check_package(self.pkg({"web/live/index.html": html}))
        self.assertEqual(len(warnings), 3)

    def test_console_storage_warning(self):
        for js in ["localStorage.getItem('theme')", 'localStorage["i18nextLng"]', "const t = localStorage.theme;", "window.localStorage . getItem( `i18nextLng` )"]:
            _, warnings = c.check_package(self.pkg({"web/live/index.html": "x", "web/live/src/app.js": js}))
            self.assertEqual(len(warnings), 1, js)
            self.assertIn("src/app.js reads the console's localStorage", warnings[0])
        for js in ["localStorage.getItem('myApp.minutes')", "localStorage.themeColor", "ctx.theme", "localStorage.setItem('myApp.theme', t)"]:
            _, warnings = c.check_package(self.pkg({"web/live/index.html": "x", "web/live/src/app.js": js}))
            self.assertEqual(warnings, [], js)

    PLAIN = "package_format_version: 1\nid: x\ndb_name: x\n"
    PY_UDF = "CREATE FUNCTION IF NOT EXISTS {{ .DB }}.f(x string) RETURNS string\nlanguage\n  Python AS $$\ndef f(x):\n    return x\n$$"
    JS_UDF = "CREATE FUNCTION IF NOT EXISTS {{ .DB }}.f(x string) RETURNS string LANGUAGE JAVASCRIPT AS $$ function f(x) { return x } $$"

    def resources(self, *names):
        return self.PLAIN + "resources:\n" + "".join(f"  - file: ddl/{n}.sql\n    type: udf\n    name: {n}\n" for n in names)

    PY = "features: [python]\nrequires: [python]\n"
    MUTABLE = "CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.m (k string, v int64) PRIMARY KEY k"

    def streams(self, *names):
        return self.PLAIN + "resources:\n" + "".join(f"  - file: ddl/{n}.sql\n    type: mutable_stream\n    name: {n}\n" for n in names)

    def test_python_udf_needs_declaring(self):
        self.bad("f needs Python UDF support (LANGUAGE PYTHON or python_table); add `features: [python]` and `requires: [python]` to manifest.yaml",
                 {"ddl/f.sql": self.PY_UDF}, manifest=self.resources("f"))
        self.bad("a, b need Python UDF support", {"ddl/a.sql": self.PY_UDF, "ddl/b.sql": "SELECT * FROM python_table ( 'x' )"}, manifest=self.resources("a", "b"))
        # One of the two is not enough: current app servers read features, 3.5.11 to 3.5.15 only requires.
        self.bad("add `features: [python]` to", {"ddl/f.sql": self.PY_UDF}, manifest=self.resources("f") + "requires: [python]\n")
        self.bad("add `requires: [python]` to", {"ddl/f.sql": self.PY_UDF}, manifest=self.resources("f") + "features: [python]\n")
        # So is python_packages, or a declaration, without DDL that needs Python.
        self.bad("the package needs Python UDF support (python_packages); add `features: [python]` and `requires: [python]`", {}, manifest=self.PLAIN + "python_packages:\n  - requests\n")
        self.bad("the package needs Python UDF support (features); add `requires: [python]`", {}, manifest=self.PLAIN + "features: [python]\n")

    def test_python_udf_declared_passes(self):
        for decl in [self.PY, "features: [Python, ' python ']\nrequires:\n  - Python\n  - python\n"]:
            self.assertEqual(c.check_package(self.pkg({"ddl/f.sql": self.PY_UDF}, manifest=self.resources("f") + decl)), ([], []))

    def test_javascript_udf_needs_nothing(self):
        m = self.resources("f")
        self.assertEqual(c.check_features(c.load_manifest(m), {"ddl/f.sql": self.JS_UDF}.get), [])
        c.check_package(self.pkg({"ddl/f.sql": self.JS_UDF}, manifest=m))

    def test_field_rules(self):
        self.bad("requires must be a list", {}, manifest=self.PLAIN + "requires: python\n")
        self.bad("features must be a list", {}, manifest=self.PLAIN + "features: python\n")
        self.bad("features must be a list", {}, manifest=self.PLAIN + "features: [1]\n")
        self.bad('resource "f": file "ddl/f.sql" not found', {}, manifest=self.resources("f"))
        self.bad('unknown value "gpu" in features (known: python, mutable_stream)', {}, manifest=self.PLAIN + "features: [gpu]\n")
        # App servers 3.5.11 to 3.5.15 refuse any value but python in requires, even on enterprise.
        self.bad('unknown value "mutable_stream" in requires (known: python)', {}, manifest=self.PLAIN + "features: [mutable_stream]\nrequires: [mutable_stream]\n")

    def test_registry_fields(self):
        read = {"ddl/f.sql": self.PY_UDF, "ddl/g.sql": self.JS_UDF, "ddl/m.sql": self.MUTABLE}.get
        for manifest, want in [
            (self.PLAIN, {}),
            (self.resources("g") + "features: []\nrequires: []\n", {}),
            (self.resources("f") + "features: [PYTHON]\nrequires: [python]\npython_packages: [requests]\n", {"features": ["python"], "requires": ["python"]}),
            (self.resources("f", "m") + "features: [mutable_stream, python]\nrequires: [python]\n", {"features": ["mutable_stream", "python"], "requires": ["python"]}),
            (self.streams("m") + "features: [mutable_stream]\n", {"features": ["mutable_stream"]}),
        ]:
            self.assertEqual(c.registry_fields(c.load_manifest(manifest), read), want, manifest)

    def test_feature_reasons(self):
        read = {"ddl/f.sql": self.PY_UDF, "ddl/g.sql": self.JS_UDF, "ddl/m.sql": self.MUTABLE}.get
        m = c.load_manifest(self.resources("f", "g", "m") + "features: [python, mutable_stream]\nrequires: [python]\npython_packages: [requests]\n")
        # Named as the app server names its sources in a refusal.
        self.assertEqual(c.feature_reasons(m, read), {
            "python": ["features", "requires", "python_packages", "resource f"],
            "mutable_stream": ["features", "resource m"],
        })
        self.assertEqual(c.check_features(m, read), ["python", "mutable_stream"])

    def test_mutable_stream_needs_declaring(self):
        self.bad("m needs mutable streams (CREATE MUTABLE STREAM); add `features: [mutable_stream]` to manifest.yaml",
                 {"ddl/m.sql": self.MUTABLE}, manifest=self.streams("m"))
        files = {f"ddl/{n}.sql": self.MUTABLE.replace(" m ", f" {n} ") for n in "abcde"}
        self.bad("a, b, c and 2 more need mutable streams", files, manifest=self.streams(*"abcde"))
        # Declaring python does not stand in for it.
        self.bad("add `features: [mutable_stream]`", {"ddl/m.sql": self.MUTABLE}, manifest=self.streams("m") + self.PY)

    def test_mutable_stream_declared_passes(self):
        for decl in ["features: [mutable_stream]\n", "features:\n  - ' Mutable_Stream '\n"]:
            self.assertEqual(c.check_package(self.pkg({"ddl/m.sql": self.MUTABLE}, manifest=self.streams("m") + decl)), ([], []))
        m = c.load_manifest(self.streams("m"))
        for ddl in ["create or replace\n  mutable  stream x (k string) primary key k", "CREATE MUTABLE STREAM x (k string) PRIMARY KEY k"]:
            self.assertEqual(c.matching_resources(m, {"ddl/m.sql": ddl}.get, c.MUTABLE_STREAM_DDL), ["m"], ddl)
        # Declared without one in the DDL: still needed (the app server merges what is declared).
        self.assertEqual(c.check_features(c.load_manifest(self.PLAIN + "features: [mutable_stream]\n"), {}.get), ["mutable_stream"])

    def test_plain_stream_needs_nothing(self):
        read = {"ddl/m.sql": "CREATE STREAM IF NOT EXISTS {{ .DB }}.mutable_streams (x int)"}.get
        self.assertEqual(c.check_features(c.load_manifest(self.streams("m")), read), [])

    def test_ui_dirs(self):
        self.assertEqual([u["dir"] for u in c.parse_uis(c.load_manifest(MANIFEST))], ["web/live"])


if __name__ == "__main__":
    unittest.main()
