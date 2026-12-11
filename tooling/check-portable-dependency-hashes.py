"""Reject unpinned downloadable artifacts in the shipped portable Python locks."""
import pathlib
import re
import tomllib

root = pathlib.Path(__file__).resolve().parents[1] / "apps/local-ai/portable"
for lock in sorted(root.rglob("uv.lock")):
    with lock.open("rb") as stream:
        packages = tomllib.load(stream)["package"]
    for package in packages:
        artifacts = [*package.get("wheels", [])]
        if "sdist" in package:
            artifacts.append(package["sdist"])
        for artifact in artifacts:
            if not re.fullmatch(r"sha256:[0-9a-f]{64}", artifact.get("hash", "")):
                raise SystemExit(f"{lock.relative_to(root)}: unpinned artifact for {package['name']}")
print("Portable Python dependency artifacts have SHA-256 pins.")
