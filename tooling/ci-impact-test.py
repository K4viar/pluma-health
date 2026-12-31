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

    def test_toolchain_inputs_outside_workspaces_still_run_the_static_contract(self):
        for path in ("docs/.prettierrc", "docs/example/package.json", "licenses/.oxlintrc.jsonc", "docs/fixture/.husky/pre-commit"):
            result = plan(path)
            self.assertTrue(result["static"], path)
            self.assertFalse(any(result[k] for k in ("test", "e2e", "android", "build")), path)

    def test_worker_is_isolated(self):
        p = plan("packaging/telemetry/cloudflare/worker.ts")
        self.assertTrue(p["worker"])
        self.assertFalse(any(p[key] for key in ("test", "lean", "build", "android", "e2e")))

    def test_agenda_has_affected_web_journeys_not_ocr(self):
        p = plan("apps/web/src/features/agenda/agenda-list.tsx")
        self.assertTrue(p["build"] and p["lean"] and p["test"])
        self.assertFalse(p["standalone"] or p["android"] or p["worker"])
        self.assertIn("quality/e2e/clinical-agenda-labs-flow.spec.ts", journeys(p))
        self.assertNotIn("quality/e2e/ocr-lab-extraction.spec.ts", journeys(p))
        self.assertNotIn("apps/server/bun-test/library.test.ts", tests(p))

    def test_dedicated_browser_journeys_follow_their_features(self):
        # Name the surface that each journey exercises, not just a changed spec file.
        # The release inventory forces new journeys to acquire a source-change sentinel.
        cases = {
            "encounters/encounters-page.tsx": {"semantic-template-editor"},
            "patient-detail/care-plan-panel.tsx": {"longitudinal-care-plan"},
            "patient-detail/overview-trends.tsx": {"clinical-trends"},
            "patient-detail/patient-overview.tsx": {"patient-overview-density"},
            "patient-detail/encounter-workspace.tsx": {"encounter-form-ergonomics", "patient-clinical-flow", "connect-delta-handover", "document-revision-history"},
            "encounters/patient-document-share.tsx": {"connect-delta-handover", "signed-original-share"},
            "patient-detail/prescription-panel.tsx": {"rx-editor-review"},
            "patient-detail/certificate-panel.tsx": {"document-purpose-flow"},
            "settings/profile-security.tsx": {"document-profile"},
            "patients/registration-drawer.tsx": {"clinical-agenda-labs-flow"},
            "vidaas-signing-panel.tsx": {"signing-diagnostics"},
            "settings/signing-diagnostics-panel.tsx": {"signing-diagnostics"},
            "settings/telemetry-settings-section.tsx": {"telemetry-settings"},
            "mobile-capture/mobile-capture-page.tsx": {"remote-microphone", "realtime-ai-clinical-flow", "linked-ai-choice"},
            "agenda/agenda-list.tsx": {"clinical-agenda-labs-flow", "google-calendar", "responsive-keyboard"},
            "library/library-hub-page.tsx": {"library-pdf-import", "semantic-template-editor", "rx-library"},
            "medcalc/medcalc-hub-page.tsx": {"medcalc-hub-and-clinical-workflows"},
            "patient-detail/lab-import.tsx": {"ocr-lab-extraction", "lab-chart-context"},
            "patient-detail/vital-correction.tsx": {"vital-correction"},
            "patient-detail/use-clinical-form-draft.ts": {"chart-draft-ai-race", "chart-amendment-guard", "private-draft-context-loss"},
            "patient-detail/omni-dialog.tsx": {"omni-chart-context"},
            "patient-detail/amendment-target.ts": {"chart-amendment-guard"},
            "assistant/assistant-chat-panel.tsx": {"linked-ai-choice"},
            "patient-detail/encounter-audio-review.tsx": {"acoustic-review"},
            "print-page.tsx": {"documents-print-flow"},
            "native-backup-panel.tsx": {"settings-backup-pairing"},
            "native-vault/patients.tsx": {"native-vault"},
        }
        covered = {"smoke"}.union(*cases.values())
        all_journeys = journeys(plan(full=True))
        self.assertEqual({f"{impact.E2E}{name}.spec.ts" for name in covered}, all_journeys)
        for module, names in cases.items():
            path = "apps/web/src/features/" + module
            self.assertIn(path, FILES)
            for dev in (True, False):
                with self.subTest(module=module, dev=dev):
                    result = plan(path, dev=dev)
                    selected = journeys(result)
                    self.assertTrue(result["e2e"] and result["test"] and result["build"])
                    self.assertEqual(result["profile"], "dev" if dev else "promotion")
                    self.assertTrue({f"{impact.E2E}{n}.spec.ts" for n in names | {"smoke"}} <= selected)
                    if module.startswith(("native-vault/", "settings/")):
                        self.assertEqual(selected, all_journeys)
                    else:
                        self.assertLess(selected, all_journeys)
                        self.assertNotIn(impact.E2E + "telemetry-settings.spec.ts", selected)

    def test_clinical_source_crossing_ocr_and_shared_ai_keeps_required_journeys(self):
        for dev in (True, False):
            with self.subTest(dev=dev):
                result = plan("apps/server/src/native-ocr-routes.ts", dev=dev)
                self.assertIn(impact.E2E + "ocr-lab-extraction.spec.ts", journeys(result))
                self.assertIn(impact.E2E + "lab-chart-context.spec.ts", journeys(result))
                self.assertNotIn(impact.E2E + "telemetry-settings.spec.ts", journeys(result))
                shared = plan("apps/web/src/lib/use-consultation-ai-choice.ts", dev=dev)
                self.assertEqual(journeys(shared), journeys(plan(full=True)))

    def test_shared_clinical_fixture_keeps_all_consumer_suites(self):
        for dev in (True, False):
            with self.subTest(dev=dev):
                result = plan("quality/seed/fixtures/manual-followup.ts", dev=dev)
                self.assertTrue(result["full"])
                self.assertIn(impact.E2E + "patient-clinical-flow.spec.ts", journeys(result))
                self.assertIn("apps/android/test/clinical-integration.test.ts", tests(result))
                self.assertIn("apps/android/test/snapshot-integration.test.ts", tests(result))

    def test_android_followup_helper_runs_its_live_hub_journey(self):
        path = "apps/android/test/longitudinal-return-journey.ts"
        self.assertIn(path, FILES)
        for dev in (True, False):
            with self.subTest(dev=dev):
                result = plan(path, dev=dev)
                self.assertIn("apps/android/test/manual-followup.test.ts", tests(result))
                self.assertTrue(result["lean"] and result["static"])

    def test_transitive_consumers_and_invariants(self):
        p = plan("packages/vault-crypto/src/envelopes.ts")
        self.assertTrue(p["standalone"] and p["e2e"] and p["lean"])
        self.assertIn("apps/server", p["affected"])
        self.assertIn("packages/vault-store", p["affected"])
        self.assertIn("apps/server/bun-test/library.test.ts", tests(p))
        self.assertIn("formal/invariants/invariants.test.ts", tests(p))
        self.assertIn("packages/client-runtime/test/encounter-live.test.ts", tests(p))

    def test_isolated_server_route_and_cross_cutting_auth(self):
        p = plan("apps/server/src/native-schedule-routes.ts")
        self.assertIn("quality/e2e/clinical-agenda-labs-flow.spec.ts", journeys(p))
        self.assertNotIn("quality/e2e/ocr-lab-extraction.spec.ts", journeys(p))
        self.assertIn("formal/invariants/invariants.test.ts", tests(p))
        self.assertEqual(journeys(plan("apps/server/src/native-auth-routes.ts")), journeys(plan(full=True)))
        self.assertEqual(journeys(plan("apps/web/src/features/auth/login-page.tsx")), journeys(plan(full=True)))
        self.assertTrue(plan("packages/contracts/src/realtime/funnel1-defaults.json")["python"])

    def test_lean_evidence_is_not_docs_only(self):
        p = plan("docs/clinical-references/medcalc/references/README.md")
        self.assertTrue(p["lean"] and p["test"])
        self.assertIn("packages/medcalc-core", p["affected"])

    def test_test_only_change(self):
        p = plan("apps/server/bun-test/library.test.ts")
        self.assertEqual(tests(p), {"apps/server/bun-test/library.test.ts"})
        self.assertTrue(p["lean"])
        self.assertFalse(p["e2e"] or p["build"])
        self.assertEqual(p["test_matrix"]["include"][0]["parallel"], 1)
        self.assertFalse(p["test_matrix"]["include"][0]["browser"])

    def test_android_native_change(self):
        p = plan("apps/android/android/app/src/main/java/br/com/plumahealth/MainActivity.kt")
        self.assertTrue(p["android"] and p["test"])
        self.assertFalse(p["e2e"] or p["standalone"])

    def test_deleted_and_unknown_files_fail_safe(self):
        p = plan("apps/web/src/features/agenda/deleted.tsx")
        self.assertTrue(p["e2e"] and p["test"])
        for path in ("bun.lock", "package.json", "apps/web/package.json", ".github/workflows/ci.yml", "tooling/ci-impact.py", "unclassified.bin"):
            with self.subTest(path=path):
                self.assertTrue(plan(path)["full"])

    def test_all_unit_files_and_journeys_selected_once_on_release(self):
        p = plan("README.md", full=True)
        actual = [f for job in p["test_matrix"]["include"] for f in job["files"]]
        self.assertCountEqual(actual, [f for f in FILES if impact.is_unit(f)])
        expected = [f for f in FILES if f.startswith(impact.E2E) and f.endswith(".spec.ts") and not f.endswith("/auth-setup.spec.ts")]
        actual = [f for job in p["e2e_matrix"]["include"] for f in job["files"]]
        self.assertCountEqual(actual, expected)
        self.assertTrue(all(p[key] for key in ("full", "static", "worker", "python", "lean", "build", "standalone", "android", "test", "e2e")))
        for job in p["test_matrix"]["include"]:
            if job["browser"]:
                self.assertEqual(job["parallel"], 1)
            else:
                self.assertFalse(any(impact.is_browser(f) for f in job["files"]))
        self.assertEqual([job["name"] for job in p["e2e_matrix"]["include"] if job["ocr"]], ["ocr"])

    def test_dev_profile_defers_only_safe_presentation_work(self):
        path = "packages/ui/src/primitives/button.tsx"
        dev, main = plan(path, dev=True), plan(path)
        self.assertEqual(dev["profile"], "dev")
        self.assertEqual(main["profile"], "promotion")
        self.assertEqual(tests(dev), tests(main))
        self.assertEqual(journeys(dev), {"quality/e2e/smoke.spec.ts", "quality/e2e/responsive-keyboard.spec.ts"})
        self.assertGreater(len(journeys(main)), len(journeys(dev)))
        path = "apps/android/src/ui.tsx"
        self.assertFalse(plan(path, dev=True)["android"])
        self.assertTrue(plan(path)["android"])
        self.assertTrue(plan("apps/android/android/app/src/main/java/br/com/plumahealth/MainActivity.kt", dev=True)["android"])

    def test_dev_cannot_reduce_critical_or_full_checks(self):
        for path in ("packages/vault-crypto/src/envelopes.ts", "packages/contracts/src/schema.ts", "apps/server/src/native-auth-routes.ts", "apps/web/src/features/auth/login-page.tsx", "bun.lock", "quality/e2e/ocr-lab-extraction.spec.ts"):
            with self.subTest(path=path):
                dev, main = plan(path, dev=True), plan(path)
                self.assertEqual(tests(dev), tests(main))
                self.assertEqual(journeys(dev), journeys(main))
                for key in ("android", "worker", "python", "lean", "standalone", "static"):
                    self.assertEqual(dev[key], main[key])
        self.assertEqual(plan("README.md", full=True, dev=True)["profile"], "full")
        self.assertTrue(plan("packages/contracts/src/schema.ts")["worker"])

    def test_runtime_documents_and_parity_are_not_plain_docs(self):
        self.assertTrue(plan("docs/access-local.md")["standalone"])
        self.assertTrue(plan("docs/architecture/multiplatform-parity.md")["static"])
        self.assertTrue(plan("docs/compliance/brazil.json")["static"])
        self.assertFalse(plan("docs/compliance/README.md")["static"])

    def test_android_javascript_and_shared_dependencies_compile(self):
        self.assertTrue(plan("apps/android/src/ui.tsx")["android"])
        self.assertTrue(plan("packages/client-runtime/src/index.ts")["android"])

    def test_shared_telemetry_quota_runs_both_implementations(self):
        p = plan("tooling/telemetry-quota-core.ts")
        self.assertTrue(p["worker"] and p["test"])
        self.assertEqual(tests(p), {"tooling/telemetry-relay.test.ts"})
        self.assertFalse(p["lean"] or p["e2e"])

    def test_gate_requires_exactly_the_planned_jobs(self):
        workflow = (impact.ROOT / ".github/workflows/ci.yml").read_text()
        gate = workflow.split("  release-gate:\n", 1)[1]
        code = textwrap.dedent(gate.split("python3 - <<'PY'\n", 1)[1].rsplit("\n          PY", 1)[0])
        keys = ("static", "worker", "python", "lean", "build", "standalone", "test", "e2e", "android")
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

    def test_standalone_tests_run_against_compiled_binary(self):
        p = plan("apps/server/bun-test/standalone-telemetry.test.ts")
        self.assertTrue(p["standalone"] and p["build"] and p["static"])
        self.assertFalse(p["test"] or p["e2e"])

    def test_ocr_spec_alone(self):
        p = plan("quality/e2e/ocr-lab-extraction.spec.ts")
        self.assertTrue(p["e2e"])
        self.assertFalse(p["test"])
        self.assertEqual([job["name"] for job in p["e2e_matrix"]["include"] if job["ocr"]], ["ocr"])

    def test_lpt_sharding_separates_heaviest_e2e_and_integration_specs(self):
        p = plan("README.md", full=True)
        e2e_shards = [set(job["files"]) for job in p["e2e_matrix"]["include"] if not job["ocr"]]
        self.assertGreaterEqual(len(e2e_shards), 6)
        heaviest_e2e = {
            "quality/e2e/medcalc-hub-and-clinical-workflows.spec.ts",
            "quality/e2e/native-vault.spec.ts",
            "quality/e2e/patient-clinical-flow.spec.ts",
        }
        for shard in e2e_shards:
            self.assertLessEqual(len(shard & heaviest_e2e), 1)
        int_shards = [set(job["files"]) for job in p["test_matrix"]["include"] if job["name"].startswith("integration-")]
        self.assertGreaterEqual(len(int_shards), 4)
        heaviest_int = {
            "apps/server/test/native-encounter.test.ts",
            "apps/server/bun-test/native-backup-api.test.ts",
            "apps/android/test/clinical-integration.test.ts",
        }
        for shard in int_shards:
            self.assertLessEqual(len(shard & heaviest_int), 1)


if __name__ == "__main__":
    unittest.main()
