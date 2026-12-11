"""Compare warm-cache uv copy and hardlink installs in isolated temporary environments."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--uv", required=True, type=Path)
    parser.add_argument("--python", required=True, type=Path)
    parser.add_argument("--repeats", type=int, default=3)
    args = parser.parse_args()
    if args.repeats < 1:
        parser.error("--repeats must be positive")
    project = Path(__file__).resolve().parents[1] / "apps/local-ai/portable/cpu"
    with tempfile.TemporaryDirectory(prefix="pluma-deps-benchmark-") as temporary:
        root = Path(temporary)
        command = [
            str(args.uv.resolve()), "sync", "--locked", "--no-dev", "--no-config",
            "--no-python-downloads", "--python", str(args.python.resolve()),
            "--project", str(project), "--extra", "pii", "--system-certs", "--no-progress",
        ]
        env = {**os.environ, "UV_CACHE_DIR": str(root / "cache")}

        def install(name, mode, offline):
            folder = root / name
            start = time.perf_counter()
            subprocess.run(
                [*command, "--link-mode", mode, *(["--offline"] if offline else [])],
                env={**env, "UV_PROJECT_ENVIRONMENT": str(folder)},
                check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            elapsed = time.perf_counter() - start
            logical = shared = 0
            for path in folder.rglob("*"):
                if path.is_file() and not path.is_symlink():
                    stat = path.stat()
                    logical += stat.st_size
                    if stat.st_nlink > 1:
                        shared += stat.st_size
            return elapsed, logical, shared

        install("warm", "copy", False)
        for iteration in range(args.repeats):
            modes = ("copy", "hardlink") if iteration % 2 == 0 else ("hardlink", "copy")
            for mode in modes:
                seconds, logical, shared = install(f"{mode}-{iteration}", mode, True)
                print(f"{mode}: {seconds:.3f}s, {logical} logical bytes, {shared} hardlinked bytes")


if __name__ == "__main__":
    main()
