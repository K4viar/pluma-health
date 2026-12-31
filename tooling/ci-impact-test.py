"""Exercise the selection contract against the real tracked repository inventory."""
import importlib.util
import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("impact", Path(__file__).with_name("ci-impact.py"))
impact = importlib.util.module_from_spec(spec)
spec.loader.exec_module(impact)
FILES = impact.tracked()


def plan(*paths, full=False, dev=False):
    return impact.plan(paths, FILES, full, dev)


def tests(result):
    return {p for job in result["test_matrix"]["include"] for p in job["files"]}


def journeys(result):
    return {p for job in result["e2e_matrix"]["include"] for p in job["files"]}


class ImpactTests(unittest.TestCase):
    def test_docs_do_not_build_or_install(self):
        for dev in (True, False):
            with self.subTest(dev=dev):
                p = plan("README.md", "docs/architecture/monorepo-blueprint.md", dev=dev)
                self.assertEqual(journeys(p), set())
                self.assertFalse(any(p[key] for key in ("full", "test", "e2e", "lean", "build", "android", "worker", "python", "static")))

    def test_dev_runs_only_affected_unit_tests(self):
        p = plan("packages/medcalc-core/src/numbers.ts", dev=True)
        self.assertTrue(p["static"])
        self.assertIn("packages/medcalc-core/test/numbers.test.ts", tests(p))
        self.assertNotIn("packages/medcalc-core/test/reference-fixtures.test.ts", tests(p))
        self.assertNotIn("tooling/telemetry-relay.test.ts", tests(p))
        self.assertTrue(plan("formal/medcalc-lean/MedCalc/Catalog.lean", dev=True)["lean"])
        for path in ("bun.lock", "apps/android/android/build.gradle", "packages/vault-crypto/src/pades.ts",
                     "quality/e2e/ocr-lab-extraction.spec.ts", "apps/desktop/main.ts", "unclassified.bin"):
            p = plan(path, dev=True)
            self.assertFalse(any(p[k] for k in ("full", "lean", "build", "e2e", "standalone", "windows",
                                                "signing", "android", "worker", "python")), path)
            self.assertTrue(all(not j["lean"] and not j["browser"] and not j["evidence"]
                                for j in p["test_matrix"]["include"]))
            self.assertFalse(any(f.startswith(("apps/server/", "formal/invariants/")) for f in tests(p)))

    def test_promotion_checks_affected_consumers_core_journeys_and_invariants(self):
        p = plan("apps/web/src/features/agenda/deleted.tsx")
        self.assertTrue(all(p[k] for k in ("static", "lean", "build", "standalone", "test", "e2e")))
        self.assertFalse(p["full"] or p["windows"] or p["android"] or p["signing"])
        self.assertIn("quality/e2e/patient-clinical-flow.spec.ts", journeys(p))
        self.assertIn("quality/e2e/native-vault.spec.ts", journeys(p))
        self.assertNotIn("quality/e2e/ocr-lab-extraction.spec.ts", journeys(p))
        self.assertNotIn("apps/server/bun-test/library.test.ts", tests(p))
        self.assertIn("formal/invariants/invariants.test.ts", tests(p))
        self.assertIn("apps/server/bun-test/library.test.ts", tests(plan("packages/contracts/src/settings.ts")))
        self.assertTrue(plan("docs/access-local.md")["standalone"])
        self.assertTrue(plan("docs/architecture/multiplatform-parity.md")["static"])

    def test_all_evidence_files_are_checked_exactly_once(self):
        matrix = json.loads((impact.ROOT / "docs/compliance/brazil.json").read_text("utf8"))
        pinned = {case["file"] for case in matrix["cases"].values()}
        for p in (plan("docs/compliance/brazil.json"), plan("apps/web/src/index.ts"), plan(full=True)):
            files = [f for job in p["test_matrix"]["include"] if job["evidence"] for f in job["files"] if f in pinned]
            self.assertCountEqual(files, pinned)

    def test_specialist_jobs_follow_their_inputs(self):
        for path, job in (("apps/android/android/build.gradle", "android"), ("apps/android/package.json", "android"),
                          ("apps/desktop/src/main.ts", "windows"), ("apps/server/src/native-vidaas-routes.ts", "signing"),
                          ("packages/vault-crypto/src/pades.ts", "signing"), ("apps/local-ai/install.py", "python"),
                          ("packages/contracts/src/settings.ts", "worker"), ("tooling/telemetry-quota-core.ts", "worker")):
            self.assertTrue(plan(path)[job], path)
        self.assertFalse(plan("packages/client-runtime/src/index.ts")["android"])
        self.assertFalse(plan("apps/android/src/ui.tsx")["android"])

    def test_missing_diff_checks_all_workspaces_within_destination_tier(self):
        main = impact.plan(None, FILES)
        self.assertTrue(main["android"] and main["worker"] and main["signing"] and main["windows"] and main["python"])
        self.assertEqual(tests(main), tests(plan(full=True)))
        dev = impact.plan(None, FILES, dev=True)
        self.assertTrue(dev["lean"] and dev["test"] and not dev["e2e"])
        self.assertNotIn("apps/android/test/google-auth-handoff.test.ts", tests(dev))

    def test_release_overrides_destination_and_runs_every_file_once(self):
        p = plan("README.md", full=True, dev=True)
        self.assertTrue(all(p[key] for key in ("full", "static", "worker", "python", "lean", "build",
                                               "standalone", "android", "windows", "signing", "test", "e2e")))
        actual = [f for job in p["test_matrix"]["include"] for f in job["files"]]
        self.assertCountEqual(actual, [f for f in FILES if impact.is_bun_test(f)])
        expected = [f for f in FILES if f.startswith("quality/e2e/") and f.endswith(".spec.ts")
                    and not f.endswith("/auth-setup.spec.ts")]
        self.assertCountEqual([f for job in p["e2e_matrix"]["include"] for f in job["files"]], expected)
        self.assertEqual([job["files"] for job in p["e2e_matrix"]["include"] if job["ocr"]],
                         [["quality/e2e/ocr-lab-extraction.spec.ts"]])

    def test_gate_requires_exactly_the_planned_jobs(self):
        workflow = (impact.ROOT / ".github/workflows/ci.yml").read_text()
        gate = workflow.split("  release-gate:\n", 1)[1]
        code = textwrap.dedent(gate.split("python3 - <<'PY'\n", 1)[1].rsplit("\n          PY", 1)[0])
        keys = ("static", "test", "windows")
        outputs = {key: "true" if key == "test" else "false" for key in keys}
        needs = {"plan": {"result": "success", "outputs": outputs}, **{key: {"result": "success" if key == "test" else "skipped"} for key in keys}}
        def status(draft="false"):
            return subprocess.run([sys.executable, "-B", "-c", code], env={**os.environ, "DRAFT": draft, "NEEDS": json.dumps(needs)}, capture_output=True).returncode
        self.assertEqual(status(), 0)
        self.assertNotEqual(status("true"), 0)
        for failure in ("skipped", "failure", "cancelled"):
            needs["test"]["result"] = failure
            self.assertNotEqual(status(), 0)
        needs["test"]["result"] = "success"
        del outputs["test"]
        self.assertNotEqual(status(), 0)
        outputs["test"] = "true"
        needs["plan"]["result"] = "failure"
        self.assertNotEqual(status(), 0)


if __name__ == "__main__":
    unittest.main()
