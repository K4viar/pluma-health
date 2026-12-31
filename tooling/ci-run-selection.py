"""Execute a validated matrix selection without interpolating filenames into a shell."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time


def files():
    result = json.loads(os.environ["FILES"])
    if not isinstance(result, list) or not result:
        raise SystemExit("Empty test selection is not a valid passing job")
    for path in result:
        if not isinstance(path, str) or Path(path).is_absolute() or ".." in Path(path).parts or not Path(path).is_file():
            raise SystemExit(f"Invalid selected test: {path!r}")
    return result


if sys.argv[1] == "bun-test":
    parallel = os.environ["PARALLEL"]
    if parallel not in {"1", "2"}:
        raise SystemExit("Invalid parallelism")
    # Bun's path filters are substring matches; the full relative tracked paths avoid broad filters.
    selected = files()
    directory = tempfile.TemporaryDirectory(prefix="pluma-ci-timings-")
    timings = Path(directory.name) / "timings.json"
    command = ["bun", "test", f"--parallel={parallel}", f"--timings={timings}", "--update-timings", *["./" + p for p in selected]]
    report = Path(directory.name) / "evidence.xml"
    if os.environ.get("EVIDENCE") == "true":
        command.extend(["--reporter=junit", f"--reporter-outfile={report}"])
elif sys.argv[1] == "e2e":
    # Playwright's arguments are regexes. Anchor each selected spec at its path end.
    command = ["bun", "run", "test:e2e", *[re.escape(p) + "$" for p in files()]]
elif sys.argv[1] == "android-sdk":
    text = Path("apps/android/android/build.gradle").read_text()
    def value(key):
        match = re.search(rf'\b{key}\s*=\s*"?([\d.]+)"?', text)
        if not match:
            raise SystemExit(f"Missing Android SDK setting: {key}")
        return match.group(1)
    sdk = value("compileSdkVersion")
    # API 37 uses the major.minor SDK package naming scheme.
    platform = f"android-{sdk}.0" if int(sdk.split('.')[0]) >= 37 and '.' not in sdk else f"android-{sdk}"
    root = os.environ.get("ANDROID_HOME") or os.environ.get("ANDROID_SDK_ROOT")
    if not root:
        raise SystemExit("Android SDK root missing (ANDROID_HOME or ANDROID_SDK_ROOT)")
    sdk_root = Path(root)
    manager = shutil.which("sdkmanager") or str(sdk_root / "cmdline-tools/latest/bin/sdkmanager")
    if not os.access(manager, os.X_OK):
        raise SystemExit(f"Android command-line tools missing: {manager}")
    packages = [f"platforms;{platform}", f"build-tools;{value('buildToolsVersion')}", f"ndk;{value('ndkVersion')}"]
    missing = [package for package in packages if not (sdk_root.joinpath(*package.split(';')) / "package.xml").is_file()]
    if not missing:
        print("Declared Android SDK packages already installed")
        raise SystemExit(0)
    command = [manager, f"--sdk_root={root}", *missing]
else:
    raise SystemExit("Unknown CI selection command")
print(json.dumps(command), flush=True)
start = time.monotonic()
result = subprocess.run(command, check=False)
metrics = {"wall_seconds": round(time.monotonic() - start, 3)}
if sys.platform != "win32":
    import resource
    usage = resource.getrusage(resource.RUSAGE_CHILDREN)
    metrics.update(user_cpu_seconds=round(usage.ru_utime, 3), system_cpu_seconds=round(usage.ru_stime, 3),
                   max_child_rss_kib=usage.ru_maxrss)
print("CI_RESOURCE_USAGE", json.dumps(metrics), flush=True)
if sys.argv[1] == "bun-test":
    try:
        if result.returncode == 0 and os.environ.get("EVIDENCE") == "true":
            subprocess.run([sys.executable, "-B", "tooling/check-compliance.py", "--junit", str(report),
                            "--shard", *selected], check=True)
        if timings.is_file():
            observed = json.loads(timings.read_text())["files"]
            absent = set(selected) - set(observed)
            # Bun emits a timing for each executed test file; prevent an unnoticed path-filter miss.
            if result.returncode == 0 and absent:
                raise SystemExit(f"Selected test files not executed: {sorted(absent)}")
            slowest = sorted(observed.items(), key=lambda pair: pair[1], reverse=True)[:10]
            print("CI_TEST_TIMINGS_MS", json.dumps(slowest), flush=True)
            if os.environ.get("GITHUB_STEP_SUMMARY"):
                with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
                    out.write(f"## Test resource usage\n\n{json.dumps(metrics)}\n\n| Test file | Duration (ms) |\n|---|---:|\n")
                    for path, duration in slowest:
                        out.write(f"| `{path}` | {duration} |\n")
        elif result.returncode == 0:
            raise SystemExit("Successful Bun run did not emit execution timings")
    finally:
        directory.cleanup()
raise SystemExit(result.returncode)
