#!/usr/bin/env python3
"""Locate QuickJS-NG sources bundled inside Cargo's locked rquickjs-sys crate."""
import json
import subprocess
import sys
from pathlib import Path


def resolve(repo_root: Path) -> Path:
    cmd = ["cargo", "metadata", "--offline", "--format-version", "1"]
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        cmd = ["cargo", "metadata", "--format-version", "1"]
        proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=True)
    meta = json.loads(proc.stdout)
    for pkg in meta.get("packages", []):
        if pkg.get("name") == "rquickjs-sys":
            manifest = Path(pkg["manifest_path"])
            qjs_dir = manifest.parent / "quickjs"
            if (qjs_dir / "quickjs.c").is_file():
                return qjs_dir
    raise RuntimeError("rquickjs-sys quickjs/ source directory not found in cargo metadata")


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
    print(resolve(root))
