#!/usr/bin/env python3
"""
Build the registry index.

Two modes:

  Local (default):
    BASE_URL=http://localhost:9090 python3 build.py
    Copies .tpapp files into registry/ and writes index.json with local URLs.

  GitHub releases (single registry release):
    GITHUB_REPO=org/repo GITHUB_RELEASE_TAG=registry-v1.0.0 python3 build.py
    Writes index.json with GitHub release download URLs.
    download_url = https://github.com/{GITHUB_REPO}/releases/download/{GITHUB_RELEASE_TAG}/{app}.tpapp
    Does NOT copy .tpapp files (they are uploaded by the CI workflow).

Each entry carries the app's engine-feature declarations (check_tpapp.FIELDS),
normalized, plus the declaration of every feature the app needs that it only
implies: `requires: [python]` for an app with `python_packages`. A feature is
needed when the manifest declares or implies it, or a resource DDL shows it
(check_tpapp.FEATURES: LANGUAGE PYTHON / python_table(, CREATE MUTABLE STREAM).
An app whose DDL needs a feature its manifest does not declare fails the build.
The app server decides at install whether the running engine has each feature
(timeplus-io/neutron#2391, #2420, #2421).
"""

import json
import os
import shutil
import sys

import yaml

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APPS_DIR = os.path.join(ROOT, "apps")
OUT_DIR = os.path.dirname(os.path.abspath(__file__))

sys.path.insert(0, os.path.join(ROOT, "scripts"))
from check_tpapp import FIELDS, Invalid, feature_reasons, registry_fields as declared_fields  # noqa: E402

GITHUB_REPO = os.environ.get("GITHUB_REPO", "").strip()
GITHUB_RELEASE_TAG = os.environ.get("GITHUB_RELEASE_TAG", "").strip()
BASE_URL = os.environ.get("BASE_URL", "http://localhost:9090").rstrip("/")


def read_from(app_dir):
    def read(path):
        full = os.path.join(app_dir, path)
        if not os.path.isfile(full):
            return None
        with open(full, encoding="utf-8", errors="replace") as f:
            return f.read()
    return read


def github_download_url(repo: str, release_tag: str, app_name: str) -> str:
    return f"https://github.com/{repo}/releases/download/{release_tag}/{app_name}.tpapp"


def registry_fields(name, manifest, read):
    """Validate the engine features one app needs and set its declaration fields as written to
    index.json (see check_tpapp.FIELDS and DECLARED_BY). Raises Invalid."""
    fields = declared_fields(manifest, read)
    for feature, reasons in feature_reasons(manifest, read).items():
        print(f"  {name}: needs {feature} ({', '.join(reasons[:4])}{', ...' if len(reasons) > 4 else ''})")
    for field in FIELDS:
        if field in fields:
            manifest[field] = fields[field]
        else:
            manifest.pop(field, None)
    return manifest


def build(apps_dir=APPS_DIR, out_dir=OUT_DIR):
    """Collect the index entries. Returns (entries, errors)."""
    entries = []
    errors = []

    for name in sorted(os.listdir(apps_dir)):
        manifest_path = os.path.join(apps_dir, name, "manifest.yaml")
        tpapp_src = os.path.join(apps_dir, name, f"{name}.tpapp")

        if not os.path.exists(manifest_path):
            continue

        with open(manifest_path) as f:
            manifest = yaml.safe_load(f)

        try:
            registry_fields(name, manifest, read_from(os.path.join(apps_dir, name)))
        except Invalid as e:
            errors.append(f"{name}: {e}")
            continue

        version = manifest.get("version", "0.0.0")
        tpapp_filename = f"{name}.tpapp"

        if GITHUB_REPO and GITHUB_RELEASE_TAG:
            manifest["download_url"] = github_download_url(GITHUB_REPO, GITHUB_RELEASE_TAG, name)
            print(f"  {name} v{version} → {manifest['download_url']}")
        else:
            if not os.path.exists(tpapp_src):
                print(f"  skip {name}: {tpapp_filename} not found (run 'make build-all' first)")
                continue
            manifest["download_url"] = f"{BASE_URL}/{tpapp_filename}"
            shutil.copy2(tpapp_src, os.path.join(out_dir, tpapp_filename))
            print(f"  {name} v{version} → {manifest['download_url']}")

        entries.append(manifest)

    return entries, errors


def main():
    entries, errors = build()
    if errors:
        for e in errors:
            print(f"error: {e}", file=sys.stderr)
        sys.exit(1)

    index_path = os.path.join(OUT_DIR, "index.json")
    with open(index_path, "w") as f:
        json.dump(entries, f, indent=2)

    print(f"\nWrote {index_path} ({len(entries)} apps)")


if __name__ == "__main__":
    main()
