"""Select checks for the PR destination or the complete release suite."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parent.parent
TEST = re.compile(r"(?:[._](?:test|spec))\.[cm]?[jt]sx?$")
STANDALONE = {"apps/server/bun-test/standalone-clinical.test.ts", "apps/server/bun-test/standalone-telemetry.test.ts"}
E2E = "quality/e2e/"
SETUP = E2E + "auth-setup.spec.ts"
OCR = E2E + "ocr-lab-extraction.spec.ts"
CORE = {E2E + name + ".spec.ts" for name in (
    "patient-clinical-flow", "medcalc-hub-and-clinical-workflows", "realtime-ai-clinical-flow",
    "documents-print-flow", "native-vault", "responsive-keyboard",
)}
DOC_ROOTS = {"README.md", "CONTRIBUTING.md", "AGENTS.md", "LICENSE", "SECURITY.md", "THIRD_PARTY_NOTICES.md"}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def tracked():
    return [p.decode() for p in git("ls-files", "-z").split(b"\0") if p]


def owner(path, workspaces):
    prefix = "/".join(path.split("/")[:2])
    return prefix if prefix in workspaces else None


def manifests(files):
    result = {}
    for path in files:
        if re.fullmatch(r"(?:apps|packages)/[^/]+/package\.json", path):
            result[path.rsplit("/", 1)[0]] = json.loads((ROOT / path).read_text("utf8"))
    return result


def closure(changed, workspaces):
    names = {data["name"]: key for key, data in workspaces.items()}
    impacted = set(changed)
    while True:
        previous = set(impacted)
        for path, data in workspaces.items():
            deps = set().union(*(data.get(key, {}).keys() for key in ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")))
            if any(names.get(dep) in impacted for dep in deps):
                impacted.add(path)
        if previous == impacted:
            return impacted


def is_bun_test(path):
    return bool(TEST.search(path)) and not path.startswith(("quality/e2e", "packaging/telemetry/cloudflare/")) and path not in STANDALONE


def lane(path):
    source = (ROOT / path).read_text("utf8")
    if re.search(r"@playwright/test|(?:chromium|firefox|webkit)\.launch\(|calculatorBrowser\(", source):
        return "browser"
    if (path.startswith(("apps/server/", "packages/server-runtime/", "packages/vault-", "packages/projections/",
                         "formal/invariants/", "packages/medcalc-presentation/", "tooling/ai-benchmark/"))
            or path.endswith(("/server-manager.test.ts", "/encounter-live.test.ts", "/chaotic-clinic.test.ts",
                              "/pipeline.test.ts", "/reference-fixtures.test.ts", "/native-engine-queue.test.ts",
                              "/engine.test.ts", "/medcalc-form.test.ts"))
            or re.search(r"hub-fixture|server/bun-test/|native-http-helpers|createNativeHttpFixture|getLeanCatalog|(?:node|bun):sqlite|Bun\.serve\(", source)):
        return "integration"
    return "unit"


def plain_doc(path):
    if path.startswith(("docs/clinical-references/", "docs/access-local.md", "docs/security-compliance.md",
                        "docs/architecture/multiplatform-parity.md", "docs/design/pluma-health-logo.svg")):
        return False
    return path in DOC_ROOTS or (path.startswith(("docs/", "licenses/")) and path.endswith((".md", ".txt")))


# Measured slow-file weights (seconds) used for LPT bin-packing across CI shards.
# Unknown/new files default to 5s (E2E) or 2s (unit/integration), keeping scheduling deterministic.
E2E_WEIGHTS = {
    "quality/e2e/medcalc-hub-and-clinical-workflows.spec.ts": 65,
    "quality/e2e/native-vault.spec.ts": 60,
    "quality/e2e/patient-clinical-flow.spec.ts": 43,
    "quality/e2e/responsive-keyboard.spec.ts": 34,
    "quality/e2e/documents-print-flow.spec.ts": 33,
    "quality/e2e/settings-backup-pairing.spec.ts": 32,
    "quality/e2e/realtime-ai-clinical-flow.spec.ts": 27,
    "quality/e2e/clinical-agenda-labs-flow.spec.ts": 25,
    "quality/e2e/remote-microphone.spec.ts": 21,
    "quality/e2e/clinical-trends.spec.ts": 11,
    "quality/e2e/acoustic-review.spec.ts": 10,
    "quality/e2e/google-calendar.spec.ts": 9,
}
TEST_WEIGHTS = {
    "apps/server/test/native-encounter.test.ts": 32,
    "apps/server/bun-test/native-backup-api.test.ts": 27,
    "apps/android/test/clinical-integration.test.ts": 25,
    "apps/server/bun-test/native-vidaas.test.ts": 23,
    "apps/server/bun-test/native-clinical-api.test.ts": 17,
    "apps/server/bun-test/native-restore-discard.test.ts": 15,
    "packages/server-runtime/bun-test/recovery-drills.test.ts": 14,
    "packages/server-runtime/bun-test/vault-lifecycle.test.ts": 14,
    "apps/server/bun-test/google-calendar.test.ts": 13,
    "apps/server/bun-test/native-scribe-receipts.test.ts": 13,
    "packages/server-runtime/bun-test/vault-envelope.test.ts": 13,
    "apps/server/bun-test/native-document-review.test.ts": 12,
    "apps/server/bun-test/assistant.test.ts": 11,
    "apps/server/bun-test/library.test.ts": 10,
    "packages/server-runtime/bun-test/native-clinical.test.ts": 10,
    "apps/server/bun-test/device-clinical-integration.test.ts": 8,
    "apps/server/bun-test/reception-and-audit.test.ts": 8,
    "formal/invariants/audit-order.test.ts": 8,
    "formal/invariants/invariants.test.ts": 8,
    "packages/server-runtime/bun-test/prescription-safety.test.ts": 8,
    "apps/server/bun-test/prescription-provider.test.ts": 8,
    "apps/server/bun-test/workspace-ops.test.ts": 7,
    "apps/server/bun-test/assistant-history.test.ts": 7,
    "apps/server/bun-test/document-output-conflict.test.ts": 7,
    "packages/client-runtime/test/encounter-live.test.ts": 7,
}


def batches(paths, count, weights=None, default_weight=2):
    # Deterministic LPT (Longest Processing Time first) bin-packing keeps shard durations balanced.
    if count <= 1 or len(paths) <= 1:
        return [list(paths)] if paths else []
    weight_map = weights or {}
    buckets = [[] for _ in range(min(count, len(paths)))]
    loads = [0] * len(buckets)
    ordered = sorted(paths, key=lambda path: (-weight_map.get(path, default_weight), path))
    for path in ordered:
        idx = min(range(len(buckets)), key=lambda i: (loads[i], len(buckets[i]), i))
        buckets[idx].append(path)
        loads[idx] += weight_map.get(path, default_weight)
    return [sorted(bucket) for bucket in buckets if bucket]


def plan(changes, files, full=False, dev=False):
    unknown = changes is None
    paths = {p for p in changes or [] if not plain_doc(p)}
    static = full or unknown or bool(paths)
    promotion = static and (full or not dev)
    ws = manifests(files)
    tests = {p for p in files if is_bun_test(p)}
    specs = {p for p in files if p.startswith(E2E) and p.endswith(".spec.ts")}
    direct = {owner(p, ws) for p in paths}
    # Changes outside a workspace, including shared fixtures, can affect any package.
    global_change = full or unknown or None in direct or any(p.endswith("/package.json") for p in paths)
    affected = set(ws) if global_change else closure(direct, ws)
    if "apps/server" in affected:
        affected.update(("apps/desktop", "apps/android", "packages/client-runtime", "packages/medcalc-ui"))
    selected = tests.copy() if global_change else {p for p in tests if owner(p, ws) in affected}
    if "packages/contracts" in affected:
        selected.add("tooling/telemetry-relay.test.ts")
    pinned = set()
    if promotion:
        evidence = json.loads((ROOT / "docs/compliance/brazil.json").read_text("utf8"))["cases"]
        pinned = {case["file"] for case in evidence.values()}
        selected.update(pinned)
        selected.update(p for p in tests if p.startswith("formal/invariants/"))
    if not selected <= tests:
        raise ValueError(f"Missing required Bun tests: {selected - tests}")

    lanes = {"unit": [], "integration": [], "browser": []}
    for path in sorted(selected):
        lanes[lane(path)].append(path)
    jobs = []
    for kind, batch in lanes.items():
        if not promotion and kind != "unit":
            continue
        shards = min(6, 1 + len(batch) // 14) if kind == "integration" else 1
        for i, group in enumerate(batches(batch, shards, TEST_WEIGHTS), 1):
            jobs.append({"name": f"{kind}-{i}", "files": group, "browser": kind == "browser",
                         "lean": kind != "unit", "evidence": bool(pinned.intersection(group)), "parallel": 2 if kind == "unit" else 1})

    journeys = []
    if promotion:
        if not (CORE | {SETUP, OCR}) <= specs:
            raise ValueError(f"Missing required journeys: {(CORE | {SETUP, OCR}) - specs}")
        chosen = specs - {SETUP, OCR} if full else CORE
        for i, group in enumerate(batches(chosen, 4 if full else 2, E2E_WEIGHTS, 5), 1):
            journeys.append({"name": f"journey-{i}", "files": group, "ocr": False})
        if full:
            journeys.append({"name": "ocr", "files": [OCR], "ocr": True})

    def touches(*prefixes):
        return full or unknown or any(path.startswith(prefixes) for path in paths)

    dependencies = full or unknown or bool(paths & {"bun.lock", ".bun-version", "package.json"})
    return {
        "profile": "full" if full else "dev" if dev else "promotion",
        "full": full, "static": static, "test": bool(jobs), "test_matrix": {"include": jobs},
        "lean": promotion or touches("formal/medcalc-lean/"), "build": promotion,
        "standalone": promotion, "e2e": promotion, "e2e_matrix": {"include": journeys},
        "android": promotion and (dependencies or touches(
            ".github/actions/setup-android/", ".github/workflows/android-release.yml",
            "apps/android/android/", "apps/android/package.json", "apps/android/metro.config",
            "apps/android/react-native.config")),
        "worker": promotion and (dependencies or touches("packaging/telemetry/cloudflare/", "tooling/telemetry-",
                                                        "packages/contracts/")),
        "python": promotion and touches("apps/local-ai/", "apps/nemotron/", "tooling/check-portable-dependency-hashes",
                                       "packages/contracts/src/realtime/funnel1-defaults.json"),
        "windows": promotion and (dependencies or touches(
            "apps/desktop/", "packaging/windows/", "packaging/electron-",
            "packaging/native-resources", "packaging/uninstall", "apps/local-ai/portable/", "quality/e2e-desktop/",
            "quality/performance/release-probe", "quality/performance/packaged-clinic", "tooling/os-native-smoke",
            "tooling/build-standalone", "tooling/desktop-package", "tooling/portable-resources", "tooling/release_candidate",
            "docs/design/pluma-health-logo.svg", ".github/workflows/os-native-verify.yml", ".github/actions/setup-windows-lean/")),
        "signing": promotion and (dependencies or any(re.search(
            r"signing|certificate|vidaas|birdid|pades|signed-pdf|trusted-timestamp|pkcs11|patient-document|"
            r"encounter-documents|clinical-domain/src/payload|vault-crypto/|shared/src/qr-svg|web/src/features/print-page",
            path) for path in paths)),
        "affected": sorted(affected), "unit_files": sum(len(job["files"]) for job in jobs),
        "journey_files": sum(len(job["files"]) for job in journeys),
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--dev", action="store_true")
    parser.add_argument("--warm-caches", action="store_true")
    parser.add_argument("--github-output", action="store_true")
    parser.add_argument("paths", nargs="*")
    args = parser.parse_args()
    changes = args.paths
    if args.base:
        # No rename detection: old and new paths are both considered, including deletions.
        try:
            git("merge-base", "--is-ancestor", args.base, "HEAD")
            changes = [p.decode() for p in git("diff", "--name-only", "-z", "--no-renames", args.base, "HEAD", "--").split(b"\0") if p]
        except subprocess.CalledProcessError:
            # Validate every workspace while keeping the destination tier.
            changes = None
    if not args.base and not changes:
        args.full = True
    if args.warm_caches:
        result = plan([], tracked())
        result.update(lean=True, static=True, profile="warm-caches")
    else:
        result = plan(changes, tracked(), args.full, args.dev)
    print(json.dumps(result, indent=2))
    if args.github_output:
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            out.write(f"profile={result['profile']}\n")
            for key in ("full", "static", "worker", "python", "lean", "build", "standalone", "android", "windows", "signing", "test", "e2e", "test_matrix", "e2e_matrix"):
                out.write(f"{key}={json.dumps(result[key], separators=(',', ':'))}\n")
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
            out.write(f"## CI impact plan\n\nMode: {result['profile']}\n\nSelected {result['unit_files']} Bun test files and {result['journey_files']} browser journey files (plus implicit auth setup when journeys run).\n\nAffected: {', '.join(result['affected']) or 'none'}\n\n```json\n{json.dumps(result, indent=2)}\n```\n")


if __name__ == "__main__":
    main()
