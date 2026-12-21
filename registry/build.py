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

Each entry's `requires` lists `python` when the app needs the engine's Python UDF
runtime: `python_packages`, `requires: [python]`, or a resource DDL with
LANGUAGE PYTHON / python_table(. An app whose DDL has a Python UDF but whose
manifest does not declare `requires: [python]` fails the build.

Each entry's `editions` lists the Timeplus editions the app is offered on
(enterprise, oss; lower-cased), as the manifest declares it, and is left out when
the app runs on every edition. An app whose DDL has CREATE MUTABLE STREAM (an
enterprise-only engine feature) must declare `editions: [enterprise]`, or the
build fails. The app server reads it into the catalog (`editions`,
`edition_supported`) and refuses install and upgrade on another edition
(timeplus-io/neutron#2420, #2421); older app servers ignore it.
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
from check_tpapp import Invalid, check_editions, check_requires, enterprise_resources, python_reasons  # noqa: E402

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
    """Validate the requirements of one app and set the derived `requires` and `editions` on
    its manifest, as written to index.json. Raises Invalid."""
    requires = check_requires(manifest, read)
    if "python" in requires:
        print(f"  {name}: requires python ({', '.join(python_reasons(manifest, read))})")
    if requires:
        manifest["requires"] = requires
    editions = check_editions(manifest, read)
    if editions:
        why = enterprise_resources(manifest, read)
        print(f"  {name}: editions {', '.join(editions)}" + (f" (mutable streams: {len(why)})" if why else ""))
        manifest["editions"] = editions
    else:
        manifest.pop("editions", None)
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
