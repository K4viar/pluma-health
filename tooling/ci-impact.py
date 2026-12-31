"""Plan CI from the checked-out merge tree and both sides of its Git diff.

No third-party dependencies; unknown paths and changes to the selection policy fail closed.
Workspace impact is deliberately coarse, while browser journeys use explicit feature mappings.
"""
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
# Runtime and integration-test relationships not expressed by package.json.
IMPLICIT = {
    "apps/desktop": {"apps/server"},
    "apps/android": {"apps/server"},
    "packages/client-runtime": {"apps/server"},
    "packages/medcalc-ui": {"apps/server"},
}
# Test-only dependencies above must not create artificial cycles in the runtime
# reverse graph; propagate them once, after the real dependency closure.
FEATURES = {
    "agenda": ["clinical-agenda-labs-flow", "google-calendar", "responsive-keyboard"],
    "assistant": ["realtime-ai-clinical-flow", "patient-clinical-flow", "linked-ai-choice"],
    "dashboard": ["smoke", "patient-clinical-flow"],
    "encounters": ["semantic-template-editor", "patient-clinical-flow", "remote-microphone", "realtime-ai-clinical-flow", "acoustic-review", "documents-print-flow", "connect-delta-handover", "signed-original-share"],
    "library": ["library-pdf-import", "semantic-template-editor", "rx-library"],
    "medcalc": ["medcalc-hub-and-clinical-workflows", "clinical-agenda-labs-flow"],
    "mobile-capture": ["remote-microphone", "realtime-ai-clinical-flow", "connect-delta-handover", "linked-ai-choice"],
    "patient-detail": [
        "patient-clinical-flow", "clinical-agenda-labs-flow", "realtime-ai-clinical-flow", "remote-microphone",
        "acoustic-review", "documents-print-flow", "medcalc-hub-and-clinical-workflows", "ocr-lab-extraction",
        "rx-library", "semantic-template-editor", "responsive-keyboard", "clinical-trends",
        "longitudinal-care-plan", "patient-overview-density", "encounter-form-ergonomics", "connect-delta-handover",
        "vital-correction", "chart-draft-ai-race", "lab-chart-context",
        "omni-chart-context", "chart-amendment-guard", "linked-ai-choice", "private-draft-context-loss",
        "rx-editor-review", "signed-original-share", "document-revision-history", "document-purpose-flow",
    ],
    "patients": ["patient-clinical-flow", "responsive-keyboard", "clinical-agenda-labs-flow"],
    "print-page.tsx": ["documents-print-flow", "signed-original-share"],
    "native-backup-panel.tsx": ["settings-backup-pairing", "native-vault"],
    "vidaas-signing-panel.tsx": ["documents-print-flow", "patient-clinical-flow", "signing-diagnostics", "signed-original-share"],
}
# Only isolated route modules are eligible for reduced journeys. Auth, vault,
# patient identity, shared server services and unknown routes remain full-browser scope.
SERVER_JOURNEYS = {
    "native-schedule-routes.ts": ["clinical-agenda-labs-flow", "google-calendar", "responsive-keyboard"],
    "native-google-calendar-routes.ts": ["google-calendar", "clinical-agenda-labs-flow"],
    "native-library-routes.ts": ["library-pdf-import", "semantic-template-editor", "rx-library", "patient-clinical-flow", "realtime-ai-clinical-flow"],
    "native-ocr-routes.ts": ["ocr-lab-extraction", "clinical-agenda-labs-flow", "library-pdf-import", "lab-chart-context"],
    "native-vidaas-routes.ts": ["documents-print-flow", "patient-clinical-flow", "signed-original-share"],
}
DOC_ROOTS = {"README.md", "CONTRIBUTING.md", "AGENTS.md", "LICENSE", "SECURITY.md", "THIRD_PARTY_NOTICES.md"}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def tracked():
    return sorted(set(p.decode() for p in git("ls-files", "-z").split(b"\0") if p))


def owner(path, workspaces):
    prefix = "/".join(path.split("/")[:2])
    return prefix if prefix in workspaces else None


def manifests(files):
    result = {}
    for path in files:
        if re.fullmatch(r"(?:apps|packages)/[^/]+/package\.json", path):
            result[path.rsplit("/", 1)[0]] = json.loads((ROOT / path).read_text())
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


def is_unit(path):
    return bool(TEST.search(path)) and not path.startswith(("quality/e2e", "packaging/telemetry/cloudflare/")) and path not in STANDALONE


def is_browser(path):
    # Browser test files directly import Playwright, including the shared MedCalc fixtures.
    return bool(re.search(r"@playwright/test|(?:chromium|firefox|webkit)\.launch\(|calculatorBrowser\(", (ROOT / path).read_text()))


def toolchain_input(path):
    # A hidden package or formatter config is executable policy even under docs/.
    name = path.rsplit("/", 1)[-1]
    return (name in {"package.json", ".bun-version", "bunfig.toml", ".eslintignore", ".prettierignore"}
            or name.startswith((".eslintrc", ".oxlintrc", ".prettierrc", ".oxfmtrc", "eslint.config.",
                                "oxlint.config.", "oxfmt.config.", "prettier.config.", "Dockerfile", "Containerfile"))
            or any(part in {".husky", ".githooks"} for part in path.split("/"))
            or name.endswith((".sh", ".ps1", ".cmd", ".bat")))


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
    "quality/e2e/patient-overview-density.spec.ts": 26,
    "quality/e2e/clinical-agenda-labs-flow.spec.ts": 25,
    "quality/e2e/encounter-form-ergonomics.spec.ts": 22,
    "quality/e2e/remote-microphone.spec.ts": 21,
    "quality/e2e/connect-delta-handover.spec.ts": 13,
    "quality/e2e/lab-chart-context.spec.ts": 12,
    "quality/e2e/clinical-trends.spec.ts": 11,
    "quality/e2e/rx-editor-review.spec.ts": 10,
    "quality/e2e/acoustic-review.spec.ts": 10,
    "quality/e2e/google-calendar.spec.ts": 9,
    "quality/e2e/rx-library.spec.ts": 9,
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
    ws = manifests(files)
    all_tests = sorted(p for p in files if is_unit(p))
    all_e2e = sorted(p for p in files if p.startswith(E2E) and p.endswith(".spec.ts"))
    direct, exact, e2e_exact, reasons = set(), set(), set(), []
    python, worker, tools, docs, e2e_all, native, lean_sources = False, False, False, False, False, False, False
    web_paths, server_paths = [], []
    for path in changes:
        area = owner(path, ws)
        if path.startswith(("formal/medcalc-lean/", "docs/clinical-references/medcalc/")):
            direct.add("packages/medcalc-core")
            lean_sources = True
        elif path.startswith("packages/medcalc-core/lean-engine/"):
            direct.add("packages/medcalc-core")
            lean_sources = True
        elif path in {"docs/access-local.md", "docs/security-compliance.md"}:
            direct.add("apps/server")  # embedded operator assets in the standalone binary
        elif path in {"docs/architecture/multiplatform-parity.md", "docs/compliance/brazil.json"}:
            tools = True  # executable parity and regulatory evidence inputs
        elif path in DOC_ROOTS or path.startswith(("licenses/", "docs/")):
            docs = True
        elif path in {"tooling/telemetry-quota-core.ts", "tooling/telemetry-relay-core.ts", "tooling/telemetry-quota.ts", "tooling/telemetry-relay.ts"}:
            worker = True
            exact.add("tooling/telemetry-relay.test.ts")
        elif path.startswith("packaging/telemetry/cloudflare/"):
            worker = True
        elif path.startswith(("apps/local-ai/", "apps/nemotron/")):
            python = True
            direct.add("apps/server")
            e2e_all = True
        elif path.startswith(E2E):
            if path in all_e2e:
                e2e_exact.add(path)
            else:
                e2e_all = True  # shared fixture, removed spec, etc.
        elif path in STANDALONE:
            pass  # exercised against the compiled binary in the build job
        elif path.startswith("formal/invariants/"):
            exact.update(p for p in all_tests if p.startswith("formal/invariants/"))
            direct.add("apps/server")
        elif area and not path.endswith("/package.json"):
            if path in all_tests:
                exact.add(path)
            elif TEST.search(path):
                direct.add(area)  # removed tests still validate their owner
            else:
                direct.add(area)
                if area == "apps/web":
                    web_paths.append(path)
                if area == "apps/server":
                    server_paths.append(path)
            if path == "packages/contracts/src/realtime/funnel1-defaults.json":
                python = True
            if path.startswith("apps/android/android/"):
                native = True
        elif path.startswith("tooling/") and path in all_tests:
            exact.add(path)
            tools = True
        else:
            # Shared tooling, CI, lockfiles, configs, manifests, unknown files and fixture changes
            # can change the meaning of every check. Do not skip them based on assumptions.
            full = True
            reasons.append(f"global/unknown: {path}")
    affected = closure(direct, ws)
    integration_affected = affected | {area for area, deps in IMPLICIT.items() if deps & affected}
    # Shared contract schemas are bundled into the Cloudflare relay.
    if "packages/contracts" in affected:
        worker = True
        exact.add("tooling/telemetry-relay.test.ts")
    # Source changes affect consumers and their own tests, even if the tests did not change.
    units = {p for p in all_tests if owner(p, ws) in integration_affected} | exact
    if affected & {"apps/server", "packages/ai-pipeline", "packages/clinical-domain", "packages/clinical-facts", "packages/contracts", "packages/medcalc-core", "packages/projections", "packages/rx-protocols", "packages/server-runtime", "packages/shared", "packages/vault-crypto", "packages/vault-store", "packages/realtime-sync"}:
        units.update(p for p in all_tests if p.startswith("formal/invariants/"))
    if "apps/desktop" in direct:
        e2e_all = True
    if "apps/server" in affected:
        if direct == {"apps/server"} and server_paths and all(p.removeprefix("apps/server/src/") in SERVER_JOURNEYS for p in server_paths):
            for path in server_paths:
                e2e_exact.update(E2E + name + ".spec.ts" for name in SERVER_JOURNEYS[path.removeprefix("apps/server/src/")])
        else:
            e2e_all = True
    if "apps/web" in affected:
        if direct != {"apps/web"} or not web_paths:
            e2e_all = True  # cross-cutting shared UI or dependency
        else:
            for path in web_paths:
                match = re.match(r"apps/web/src/features/([^/]+)", path)
                feature = match.group(1) if match else None
                if feature not in FEATURES:
                    e2e_all = True
                else:
                    e2e_exact.update(E2E + name + ".spec.ts" for name in FEATURES[feature])
    if full:
        units = set(all_tests)
        e2e_all = True
        python = worker = native = True
        affected = set(ws)
    # Only presentation-only workspace edits get a reduced development smoke set.
    # Clinical state, auth, vault, contracts, explicit journey changes and unknown paths retain main scope.
    dev_visual = dev and not full and bool(direct) and direct <= {"packages/ui", "packages/design-tokens"} and not e2e_exact and not (python or worker or lean_sources)
    if dev_visual and e2e_all:
        e2e_all = False
        e2e_exact.update(E2E + name + ".spec.ts" for name in ("smoke", "responsive-keyboard"))
        reasons.append("dev presentation-only: defer extended browser journeys until promotion")
    if e2e_all:
        e2e_exact = set(all_e2e)
    elif e2e_exact:
        e2e_exact.add(E2E + "smoke.spec.ts")
    # A missing explicit mapping is a broken policy, not a successful skip.
    if not exact <= set(all_tests):
        raise ValueError(f"Missing selected unit tests: {exact - set(all_tests)}")
    if not e2e_exact <= set(all_e2e):
        raise ValueError(f"Missing browser journeys: {e2e_exact - set(all_e2e)}")
    # Setup is a Playwright project dependency and runs once per selected journey job.
    setup = E2E + "auth-setup.spec.ts"
    if len(e2e_exact) > 1:
        e2e_exact.discard(setup)
    browser = sorted(p for p in units if is_browser(p))
    integration = sorted(p for p in units - set(browser) if p.startswith(("apps/server/", "packages/server-runtime/", "packages/vault-crypto/", "packages/vault-store/", "formal/invariants/")) or p.endswith("/encounter-live.test.ts") or p.startswith("apps/android/test/") or p.endswith("/server-manager.test.ts"))
    pure = sorted(units - set(browser) - set(integration))
    integration_shards = 6 if len(integration) > 50 else 4 if len(integration) > 30 else 2 if len(integration) > 12 else 1
    jobs = []
    for kind, paths, count, parallel in [("unit", pure, 2 if full else 1, 2), ("integration", integration, integration_shards, 1), ("browser", browser, 1, 1)]:
        for idx, batch in enumerate(batches(paths, count, TEST_WEIGHTS, 2), 1):
            jobs.append({"name": f"{kind}-{idx}", "files": batch, "browser": kind == "browser", "parallel": parallel})
    e2e_jobs = []
    ocr = E2E + "ocr-lab-extraction.spec.ts"
    non_ocr = sorted(e2e_exact - {ocr})
    e2e_shards = 8 if len(non_ocr) >= 16 else 4 if len(non_ocr) >= 8 else 2 if len(non_ocr) >= 4 else 1
    for idx, batch in enumerate(batches(non_ocr, e2e_shards, E2E_WEIGHTS, 5), 1):
        e2e_jobs.append({"name": f"journey-{idx}", "files": batch, "ocr": False})
    if ocr in e2e_exact:
        e2e_jobs.append({"name": "ocr", "files": [ocr], "ocr": True})
    standalone = full or bool(affected & {"apps/server", "apps/desktop"}) and bool(direct - {"apps/web", "packages/ui", "packages/design-tokens", "packages/medcalc-ui", "packages/medcalc-presentation"}) or bool(STANDALONE & set(changes))
    # Lean is needed by native-server fixtures and calculator tests, not plain UI or pure utilities.
    def needs_lean(p):
        return p.startswith(("apps/server/", "apps/android/test/", "apps/desktop/test/server-manager", "packages/server-runtime/", "packages/medcalc-", "formal/invariants/", "packages/rx-protocols/", "packages/ai-pipeline/", "tooling/ai-benchmark/")) or p.endswith("/encounter-live.test.ts")
    for job in jobs:
        job["lean"] = any(needs_lean(p) for p in job["files"])
    lean = full or lean_sources or standalone or bool(e2e_jobs) or any(job["lean"] for job in jobs)
    static = full or bool(direct or exact or e2e_exact or tools or native or standalone) or any(toolchain_input(p) for p in changes)
    android = native or full or "apps/android" in affected
    # Native/Gradle or shared clinical dependency edits still compile in dev. Only isolated JS/TS
    # edits and presentation token changes may defer the native build to promotion.
    if dev and not full and not native and direct and direct <= {"apps/android", "packages/ui", "packages/design-tokens"} and all(p.startswith(("apps/android/src/", "apps/android/test/", "packages/ui/", "packages/design-tokens/")) or p in DOC_ROOTS for p in changes):
        if android:
            reasons.append("dev presentation/JS: defer native Android build until promotion")
        android = False
    result = {"full": full, "profile": "full" if full else "dev" if dev else "promotion", "static": static, "worker": worker, "python": python, "lean": lean, "build": standalone or bool(e2e_jobs), "standalone": standalone, "android": android, "test": bool(jobs), "e2e": bool(e2e_jobs), "docs": docs, "test_matrix": {"include": jobs}, "e2e_matrix": {"include": e2e_jobs}, "affected": sorted(affected), "reasons": reasons, "changed": sorted(changes), "unit_files": len(units), "journey_files": len(e2e_exact)}
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--base")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--dev", action="store_true")
    parser.add_argument("--warm-lean", action="store_true")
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
            args.full = True
    if not args.base and not changes:
        args.full = True
    if args.warm_lean:
        result = plan([], tracked())
        result["lean"] = True
        result["reasons"] = ["default branch proof cache publication only"]
    else:
        result = plan(changes, tracked(), args.full, args.dev)
    print(json.dumps(result, indent=2))
    if args.github_output:
        with open(os.environ["GITHUB_OUTPUT"], "a") as out:
            for key in ("full", "static", "worker", "python", "lean", "build", "standalone", "android", "test", "e2e", "test_matrix", "e2e_matrix"):
                out.write(f"{key}={json.dumps(result[key], separators=(',', ':'))}\n")
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as out:
            out.write(f"## CI impact plan\n\nMode: {result['profile']}\n\nSelected {result['unit_files']} Bun test files and {result['journey_files']} browser journey files (including implicit setup as needed).\n\nAffected: {', '.join(result['affected']) or 'none'}\n\n```json\n{json.dumps(result, indent=2)}\n```\n")


if __name__ == "__main__":
    main()
