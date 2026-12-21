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

    def test_python_udf_needs_requires(self):
        self.bad("f needs Python UDF support", {"ddl/f.sql": self.PY_UDF}, manifest=self.resources("f"))
        self.bad("a, b need Python UDF support", {"ddl/a.sql": self.PY_UDF, "ddl/b.sql": "SELECT * FROM python_table ( 'x' )"}, manifest=self.resources("a", "b"))
        # python_packages alone does not stand in for the declaration: the lint is about the DDL.
        self.bad("add `requires: [python]`", {"ddl/f.sql": self.PY_UDF}, manifest=self.resources("f") + "python_packages:\n  - requests\n")

    def test_python_udf_declared_passes(self):
        for req in ["requires: [python]\n", "requires:\n  - Python\n  - python\n"]:
            self.assertEqual(c.check_package(self.pkg({"ddl/f.sql": self.PY_UDF}, manifest=self.resources("f") + req)), ([], []))

    def test_javascript_udf_needs_nothing(self):
        m = self.resources("f")
        self.assertEqual(c.check_requires(c.load_manifest(m), {"ddl/f.sql": self.JS_UDF}.get), [])
        c.check_package(self.pkg({"ddl/f.sql": self.JS_UDF}, manifest=m))

    def test_requires_rules(self):
        self.bad('unknown value "rust" in requires (known: python)', {}, manifest=self.PLAIN + "requires: [rust]\n")
        self.bad("requires must be a list", {}, manifest=self.PLAIN + "requires: python\n")
        self.bad('resource "f": file "ddl/f.sql" not found', {}, manifest=self.resources("f"))

    def test_derived_requires(self):
        read = {"ddl/f.sql": self.PY_UDF, "ddl/g.sql": self.JS_UDF}.get
        for manifest, want in [
            (self.PLAIN, []),
            (self.resources("g") + "python_packages:\n  - requests\n", ["python"]),
            (self.resources("f") + "requires: [python]\n", ["python"]),
        ]:
            self.assertEqual(c.check_requires(c.load_manifest(manifest), read), want, manifest)
        m = c.load_manifest(self.resources("f", "g") + "requires: [python]\npython_packages: [requests]\n")
        self.assertEqual(c.python_reasons(m, read), ["python_packages", "requires: python", "resource f"])

    MUTABLE = "CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.m (k string, v int64) PRIMARY KEY k"

    def streams(self, *names):
        return self.PLAIN + "resources:\n" + "".join(f"  - file: ddl/{n}.sql\n    type: mutable_stream\n    name: {n}\n" for n in names)

    def test_mutable_stream_needs_enterprise(self):
        self.bad("m creates a mutable stream, which only the enterprise edition has; add `editions: [enterprise]`",
                 {"ddl/m.sql": self.MUTABLE}, manifest=self.streams("m"))
        files = {f"ddl/{n}.sql": self.MUTABLE.replace(" m ", f" {n} ") for n in "abcde"}
        self.bad("a, b, c and 2 more create mutable streams", files, manifest=self.streams(*"abcde"))
        for eds in ["[oss]", "[enterprise, oss]", "[]"]:
            with self.assertRaises(c.Invalid, msg=eds) as cm:
                c.check_package(self.pkg({"ddl/m.sql": self.MUTABLE}, manifest=self.streams("m") + f"editions: {eds}\n"))
            self.assertIn("enterprise", str(cm.exception))
        self.bad("but editions lists oss; set `editions: [enterprise]`", {"ddl/m.sql": self.MUTABLE}, manifest=self.streams("m") + "editions: [Enterprise, OSS]\n")

    def test_mutable_stream_declared_passes(self):
        for eds in ["editions: [enterprise]\n", "editions:\n  - Enterprise\n  - ' enterprise '\n"]:
            self.assertEqual(c.check_package(self.pkg({"ddl/m.sql": self.MUTABLE}, manifest=self.streams("m") + eds)), ([], []))
        for ddl in ["create or replace\n  mutable  stream x (k string) primary key k", "CREATE MUTABLE STREAM x (k string) PRIMARY KEY k"]:
            self.assertEqual(c.enterprise_resources(c.load_manifest(self.streams("m")), {"ddl/m.sql": ddl}.get), ["m"], ddl)

    def test_plain_stream_needs_no_edition(self):
        read = {"ddl/m.sql": "CREATE STREAM IF NOT EXISTS {{ .DB }}.mutable_streams (x int)", "ddl/f.sql": self.JS_UDF}.get
        self.assertEqual(c.check_editions(c.load_manifest(self.streams("m")), read), [])
        # Any app may restrict itself to an edition without a mutable stream.
        self.assertEqual(c.check_editions(c.load_manifest(self.resources("f") + "editions: [OSS, oss]\n"), read), ["oss"])
        self.assertEqual(c.check_editions(c.load_manifest(self.resources("f") + "editions: [enterprise, oss]\n"), read), ["enterprise", "oss"])

    def test_editions_rules(self):
        self.bad('unknown value "cloud" in editions (known: enterprise, oss)', {}, manifest=self.PLAIN + "editions: [cloud]\n")
        self.bad("editions must be a list", {}, manifest=self.PLAIN + "editions: enterprise\n")
        self.bad("editions must be a list", {}, manifest=self.PLAIN + "editions: [1]\n")
        # `enterprise` is an edition, not a capability: requires stays python only.
        self.bad('unknown value "enterprise" in requires', {}, manifest=self.PLAIN + "requires: [enterprise]\n")

    def test_ui_dirs(self):
        self.assertEqual([u["dir"] for u in c.parse_uis(c.load_manifest(MANIFEST))], ["web/live"])


if __name__ == "__main__":
    unittest.main()
