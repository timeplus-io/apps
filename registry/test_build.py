#!/usr/bin/env python3
"""Tests for build.py. Run: python3 -m unittest discover -s registry -p 'test_*.py'"""

import contextlib
import io
import os
import shutil
import tempfile
import unittest

import build

PLAIN = "package_format_version: 1\nid: io.example.{name}\nname: {name}\nversion: 1.0.0\ndb_name: x\n"
MUTABLE = "CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.m (k string) PRIMARY KEY k"
PY_UDF = "CREATE FUNCTION IF NOT EXISTS {{ .DB }}.f(x string) RETURNS string LANGUAGE PYTHON AS $$\ndef f(x):\n    return x\n$$"


class Build(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)

    def app(self, name, extra="", ddl=None):
        d = os.path.join(self.dir, name)
        os.makedirs(os.path.join(d, "ddl"))
        manifest = PLAIN.format(name=name) + extra
        if ddl is not None:
            manifest += "resources:\n  - file: ddl/001.sql\n    type: stream\n    name: r\n"
            with open(os.path.join(d, "ddl", "001.sql"), "w") as f:
                f.write(ddl)
        with open(os.path.join(d, "manifest.yaml"), "w") as f:
            f.write(manifest)
        with open(os.path.join(d, f"{name}.tpapp"), "w") as f:
            f.write("zip")

    def run_build(self):
        with contextlib.redirect_stdout(io.StringIO()):
            entries, errors = build.build(self.dir, self.dir)
        return {e["name"]: e for e in entries}, errors

    def test_editions_copied_and_derived(self):
        self.app("ent", "editions: [Enterprise]\n", MUTABLE)
        self.app("plain", "", "CREATE STREAM IF NOT EXISTS {{ .DB }}.s (x int)")
        self.app("empty", "editions: []\n")
        self.app("oss", "editions: [oss]\n")
        entries, errors = self.run_build()
        self.assertEqual(errors, [])
        self.assertEqual(entries["ent"]["editions"], ["enterprise"])
        self.assertEqual(entries["oss"]["editions"], ["oss"])
        # Every edition: the key is left out of index.json, not written empty.
        self.assertNotIn("editions", entries["plain"])
        self.assertNotIn("editions", entries["empty"])
        self.assertEqual(entries["ent"]["download_url"], f"{build.BASE_URL}/ent.tpapp")

    def test_undeclared_mutable_stream_fails(self):
        self.app("ent", "", MUTABLE)
        self.app("both", "editions: [enterprise, oss]\n", MUTABLE)
        self.app("ok", "")
        entries, errors = self.run_build()
        self.assertEqual(list(entries), ["ok"])
        self.assertEqual(len(errors), 2)
        self.assertTrue(errors[0].startswith("both: r creates a mutable stream"), errors[0])
        self.assertIn("add `editions: [enterprise]`", errors[1])

    def test_requires_and_editions_together(self):
        self.app("py", "requires: [python]\neditions: [enterprise]\n", PY_UDF + "\n-- " + MUTABLE)
        self.app("bad", "editions: [cloud]\n")
        entries, errors = self.run_build()
        self.assertEqual((entries["py"]["requires"], entries["py"]["editions"]), (["python"], ["enterprise"]))
        self.assertEqual(errors, ['bad: unknown value "cloud" in editions (known: enterprise, oss)'])

    def test_repo_apps(self):
        """Every app in the repository passes, and the enterprise ones are the ones with mutable streams."""
        with contextlib.redirect_stdout(io.StringIO()):
            entries, errors = [], []
            for name in sorted(os.listdir(build.APPS_DIR)):
                path = os.path.join(build.APPS_DIR, name, "manifest.yaml")
                if not os.path.exists(path):
                    continue
                with open(path) as f:
                    m = build.yaml.safe_load(f)
                read = build.read_from(os.path.join(build.APPS_DIR, name))
                try:
                    entries.append((name, build.registry_fields(name, m, read), read))
                except build.Invalid as e:
                    errors.append(f"{name}: {e}")
        self.assertEqual(errors, [])
        for name, m, read in entries:
            self.assertEqual(m.get("editions"), ["enterprise"] if build.enterprise_resources(m, read) else None, name)


if __name__ == "__main__":
    unittest.main()
