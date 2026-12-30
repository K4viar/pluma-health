"""Read-only GitHub release checks. Local output contains verified assets, never signing inputs."""
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPO = "K4viar/pluma-health"
TAG = re.compile(r"v[0-9]+\.[0-9]+\.[0-9]+-alpha(?:\.[0-9]+)?")
SHA = re.compile("[0-9a-f]{40}")
WORKFLOWS = ("ci.yml", "os-native-verify.yml", "android-release.yml")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def gh(*args):
    return subprocess.run(["gh", *map(str, args)], check=True, capture_output=True, text=True).stdout


def api(path):
    return json.loads(gh("api", f"repos/{REPO}/{path}"))


def tag_commit(tag):
    obj = api(f"git/ref/tags/{tag}")["object"]
    while obj["type"] == "tag":
        obj = api("git/tags/" + obj["sha"])["object"]
    require(obj["type"] == "commit" and SHA.fullmatch(obj["sha"]), "Invalid remote tag commit")
    return obj["sha"]


def assets(tag):
    return (f"Pluma-Health-{tag[1:]}-windows-x64.exe", f"Pluma-Health-{tag[1:]}-android.apk")


def require_run(workflow, run_id, tag, sha):
    require(re.fullmatch("[1-9][0-9]*", run_id), "Invalid workflow run ID")
    run = api(f"actions/runs/{run_id}")
    require(run["path"] == ".github/workflows/" + workflow
            and run["repository"]["full_name"] == REPO
            and run["head_repository"]["full_name"] == REPO
            and run["status"] == "completed" and run["conclusion"] == "success",
            f"Unsuccessful or unrelated {workflow} run {run_id}")
    tag_push = run["event"] == "push" and run["head_branch"] == tag and run["head_sha"] == sha
    # A manual Android run executes the protected workflow from main and builds the selected tag.
    # The immutable build-source receipt packaged alongside the signed APK must still match below.
    manual_android = (workflow == "android-release.yml" and run["event"] == "workflow_dispatch"
                      and run["head_branch"] == "main")
    require(tag_push or manual_android, f"{workflow} run is not for this source")
    if workflow == "ci.yml":
        jobs = json.loads(gh("api", "--paginate", "--slurp",
                             f"repos/{REPO}/actions/runs/{run_id}/attempts/{run['run_attempt']}/jobs?per_page=100"))
        require(any(job["name"] == "release-gate" and job["conclusion"] == "success"
                    for page in jobs for job in page["jobs"]), "Exact CI release-gate did not pass")


def line(hash_value, name):
    return f"{hash_value}  {name}\n".encode("ascii")


def read_sums(path):
    sums = {}
    for entry in path.read_text(encoding="ascii").splitlines():
        match = re.fullmatch(r"([a-f0-9]{64}) [ *]([a-zA-Z0-9][a-zA-Z0-9._-]*)", entry)
        require(match and match[2] not in sums, "Invalid or duplicate checksum entry")
        sums[match[2]] = match[1]
    return sums


def checked_artifact(directory, name, checksum, tag, sha):
    require((directory / "source.txt").read_text(encoding="ascii").splitlines() == [tag, sha],
            f"Wrong build source: {name}")
    p = directory / name
    require(p.is_file() and not p.is_symlink() and p.stat().st_size > 0, f"Missing artifact: {name}")
    fingerprint = digest(p)
    require(read_sums(directory / checksum) == {name: fingerprint}, f"Checksum mismatch: {name}")
    return fingerprint


def published(tag, sha, local_sums, scratch):
    # Query by tag. Never interpret an outage/403 as an absent release.
    try:
        raw = gh("release", "view", tag, "--repo", REPO, "--json", "isDraft,tagName,assets")
    except subprocess.CalledProcessError as err:
        if err.stderr.strip().lower() == "release not found":
            return True, "no published release; retain candidate artifacts"
        raise
    state = json.loads(raw)
    require(state["tagName"] == tag, "Release tag mismatch")
    if state["isDraft"]:
        return True, "draft exists; maintainers may stage the complete candidate"
    # Nothing below can change the release. Inspect actual bytes, not a presumed stable API digest.
    names = [asset["name"] for asset in state["assets"]]
    promotion = set(local_sums) == set(assets(tag))
    has_provenance = "candidate.json" in names
    if promotion:
        expected_names = set(local_sums) | {"SHA256SUMS.txt"}
        if has_provenance:
            expected_names.add("candidate.json")
        require(sorted(names) == sorted(expected_names),
                "Published asset set differs. Use a new version; do not replace or add assets.")
    downloads = ["SHA256SUMS.txt", *local_sums]
    if has_provenance:
        downloads.append("candidate.json")
    for name in downloads:
        require(names.count(name) == 1, f"Published {name} missing or ambiguous. Use a new version.")
        gh("release", "download", tag, "--repo", REPO, "--pattern", name, "--dir", scratch)
    sums = read_sums(scratch / "SHA256SUMS.txt")
    if promotion:
        require(sums == local_sums, "Published combined manifest differs. Use a new version.")
    for name, expected in local_sums.items():
        require(sums.get(name) == expected and digest(scratch / name) == expected,
                f"Published {name} differs. Use a new version; do not replace assets.")
    if has_provenance:
        provenance = json.loads((scratch / "candidate.json").read_text(encoding="ascii"))
        require(isinstance(provenance, dict)
                and provenance.get("repository") == REPO
                and provenance.get("tag") == tag
                and provenance.get("commit") == sha
                and provenance.get("sha256") == sums
                and set(sums) == set(assets(tag)),
                "Published candidate provenance differs. Use a new version.")
        scope = "published assets and provenance identical" if promotion else "published APK and provenance match; Windows bytes unchecked"
    else:
        scope = ("legacy published Windows and APK bytes match; provenance unavailable" if promotion else
                 "legacy published APK matches; Windows bytes and provenance unverified")
    return False, scope + "; no operation (do not promote or rewrite)"


def prepare(args, temp, sha):
    ids = [args.ci_run, args.windows_run, args.android_run]
    for workflow, run_id in zip(WORKFLOWS, ids, strict=True):
        require_run(workflow, run_id, args.tag, sha)
    target = temp / "candidate"
    target.mkdir()
    hashes = {}
    packages = [
        (ids[1], "desktop-windows-latest", "SHA256SUMS-desktop-windows-x64.txt"),
        (ids[2], f"android-signed-{args.tag}", "SHA256SUMS-android.txt"),
    ]
    for name, (run_id, bundle, checksum) in zip(assets(args.tag), packages, strict=True):
        parts = temp / bundle
        gh("run", "download", run_id, "--name", bundle, "--repo", REPO, "--dir", parts)
        hashes[name] = checked_artifact(parts, name, checksum, args.tag, sha)
        shutil.copyfile(parts / name, target / name)
    (target / "SHA256SUMS.txt").write_bytes(b"".join(line(hashes[name], name) for name in sorted(hashes)))
    sources = {"tag": args.tag, "commit": sha, "repository": REPO, "sha256": hashes,
               "runs": dict(zip(WORKFLOWS, ids, strict=True))}
    (target / "candidate.json").write_text(json.dumps(sources, indent=2, sort_keys=True) + "\n", encoding="ascii")
    may_stage, state = published(args.tag, sha, hashes, temp)
    require(tag_commit(args.tag) == sha, "Release tag moved during verification")
    if not may_stage:
        return state
    if args.out.exists():
        require(args.out.is_dir()
                and {p.name for p in args.out.iterdir()} == {p.name for p in target.iterdir()}
                and all(not (args.out / p.name).is_symlink() and digest(p) == digest(args.out / p.name)
                        for p in target.iterdir()), "Output directory already contains a different candidate")
    else:
        target.rename(args.out)
    return state


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="cmd", required=True)
    android = commands.add_parser("check-android")
    android.add_argument("tag")
    android.add_argument("sha")
    android.add_argument("signed", type=Path)
    candidate = commands.add_parser("prepare")
    for arg in ("tag", "ci_run", "windows_run", "android_run"):
        candidate.add_argument(arg)
    candidate.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    require(TAG.fullmatch(args.tag), "Expected an alpha version tag")
    with tempfile.TemporaryDirectory(dir=args.out.parent if args.cmd == "prepare" else None) as directory:
        tmp = Path(directory)
        sha = tag_commit(args.tag)
        if args.cmd == "prepare":
            print(prepare(args, tmp, sha))
        else:
            require(args.sha == sha, "Checked-out commit no longer matches tag")
            name = assets(args.tag)[1]
            checksum = checked_artifact(args.signed, name, "SHA256SUMS-android.txt", args.tag, sha)
            _, state = published(args.tag, sha, {name: checksum}, tmp)
            require(tag_commit(args.tag) == sha, "Release tag moved during verification")
            print(state)


if __name__ == "__main__":
    try:
        main()
    except subprocess.CalledProcessError as exc:
        sys.exit(f"GitHub read failed; nothing published: {exc.stderr.strip()}")
    except (ValueError, OSError, KeyError) as exc:
        sys.exit(str(exc))
