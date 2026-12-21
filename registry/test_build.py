#!/usr/bin/env python3
"""Tests for build.py. Run: python3 -m unittest discover -s registry -p 'test_*.py'"""

import contextlib
import io
import os
import shutil
import tempfile
import unittest

import build
from check_tpapp import MUTABLE_STREAM_DDL, PYTHON_DDL, matching_resources

PLAIN = "package_format_version: 1\nid: io.example.{name}\nname: {name}\nversion: 1.0.0\ndb_name: x\n"
MUTABLE = "CREATE MUTABLE STREAM IF NOT EXISTS {{ .DB }}.m (k string) PRIMARY KEY k"
PY_UDF = "CREATE FUNCTION IF NOT EXISTS {{ .DB }}.f(x string) RETURNS string LANGUAGE PYTHON AS $$\ndef f(x):\n    return x\n$$"
PY = "features: [python]\nrequires: [python]\n"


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

    def test_features_copied(self):
        self.app("ms", "features: [Mutable_Stream]\n", MUTABLE)
        self.app("both", "features: [mutable_stream, python]\nrequires: [python]\npython_packages: [requests]\n", PY_UDF + "\n-- " + MUTABLE)
        self.app("plain", "", "CREATE STREAM IF NOT EXISTS {{ .DB }}.s (x int)")
        self.app("empty", "features: []\nrequires: []\n")
        entries, errors = self.run_build()
        self.assertEqual(errors, [])
        self.assertEqual(entries["ms"]["features"], ["mutable_stream"])
        self.assertNotIn("requires", entries["ms"])
        self.assertEqual((entries["both"]["features"], entries["both"]["requires"]), (["mutable_stream", "python"], ["python"]))
        # Nothing needed: the keys are left out of index.json, not written empty.
        for name in ("plain", "empty"):
            self.assertNotIn("features", entries[name])
            self.assertNotIn("requires", entries[name])
        self.assertEqual(entries["ms"]["download_url"], f"{build.BASE_URL}/ms.tpapp")

    def test_undeclared_feature_fails(self):
        self.app("ms", "", MUTABLE)
        self.app("py", "requires: [python]\n", PY_UDF)
        self.app("pkgs", "python_packages: [requests]\n")
        self.app("bad", "features: [gpu]\n")
        self.app("ok", "")
        entries, errors = self.run_build()
        self.assertEqual(list(entries), ["ok"])
        self.assertEqual(errors, [
            'bad: unknown value "gpu" in features (known: python, mutable_stream)',
            "ms: r needs mutable streams (CREATE MUTABLE STREAM); add `features: [mutable_stream]` to manifest.yaml so the installer and the console refuse the package up front on an engine without it",
            "pkgs: the package needs Python UDF support (python_packages); add `features: [python]` and `requires: [python]` to manifest.yaml so the installer and the console refuse the package up front on an engine without it",
            "py: r needs Python UDF support (LANGUAGE PYTHON or python_table); add `features: [python]` to manifest.yaml so the installer and the console refuse the package up front on an engine without it",
        ])

    def test_repo_apps(self):
        """Every app in the repository passes, and declares exactly the features its DDL and
        python_packages show; a Python app also keeps requires: [python]."""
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
            want = set()
            if matching_resources(m, read, MUTABLE_STREAM_DDL):
                want.add("mutable_stream")
            if matching_resources(m, read, PYTHON_DDL) or m.get("python_packages"):
                want.add("python")
            self.assertEqual(set(m.get("features") or []), want, name)
            self.assertEqual(m.get("requires"), ["python"] if "python" in want else None, name)


if __name__ == "__main__":
    unittest.main()
