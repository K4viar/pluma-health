"""Mutation checks for the clinical evidence gate; uses no patient data or network."""
import copy
import json
import runpy
import tempfile
import unittest
from datetime import date
from pathlib import Path

gate = runpy.run_path(str(Path(__file__).with_name("check-compliance.py")))
baseline = json.loads(gate["MATRIX"].read_text("utf8"))
day = date.fromisoformat(baseline["reviewedOn"])


def verify(matrix, when=day):
    return gate["validate"](matrix, gate["ROOT"], when)


class MatrixTests(unittest.TestCase):
    def test_real_inventory(self):
        self.assertEqual(len(verify(baseline)), len(baseline["cases"]))

    def test_missing_scope_or_fabricated_control(self):
        for mutation in ("missing", "anchor", "approval", "no-test", "source", "limit", "scope"):
            with self.subTest(mutation=mutation):
                data = copy.deepcopy(baseline)
                row = data["requirements"][0]
                if mutation == "missing":
                    data["requirements"].pop()
                elif mutation == "anchor":
                    row["controls"][0] += "_DOES_NOT_EXIST"
                elif mutation == "approval":
                    row["status"] = "certified"
                elif mutation == "no-test":
                    row["cases"] = []
                elif mutation == "source":
                    data["sources"]["cfm-doc"]["url"] = "https://sistemas.cfm.org.br.example.com"
                elif mutation == "limit":
                    row["limit"] = ""
                else:
                    row["authority"] = {"no-such-source": "art. 2"}
                with self.assertRaises(ValueError):
                    verify(data)

    def test_symbolic_draft_cannot_be_promoted_to_evidence_of_regulated_issuance(self):
        data = copy.deepcopy(baseline)
        row = next(r for r in data["requirements"] if r["id"] == "rx-sncr")
        row["status"] = "tested-control"
        with self.assertRaisesRegex(ValueError, "contradicts"):
            verify(data)
        row["status"] = "not-supported"
        row["cases"] = ["externo"]
        with self.assertRaisesRegex(ValueError, "contradicts"):
            verify(data)

    def test_transition_includes_end_day_but_cannot_silently_roll_forward(self):
        until = date.fromisoformat(next(r["reviewBy"] for r in baseline["requirements"] if r["id"] == "rx-ret"))
        verify(baseline, until)
        with self.assertRaisesRegex(ValueError, "expired"):
            verify(baseline, date.fromordinal(until.toordinal() + 1))

    def test_junit_must_prove_the_exact_file_name_and_assertions(self):
        case = ("apps/example.test.ts", "must block")
        passed = '<testcase file="apps/example.test.ts" name="must block" assertions="3"/>'
        bad = [
            "", passed + passed, passed.replace('assertions="3"', 'assertions="0"'),
            passed.replace("must block", "unrelated"), passed.replace("apps/", "other/"),
            *(passed.replace("/>", f"><{status}/></testcase>") for status in ("skipped", "failure", "error")),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            xml = Path(tmp, "test.xml")
            def check(text):
                xml.write_text("<testsuites><testsuite>" + text + "</testsuite></testsuites>", encoding="utf8")
                gate["check_report"](xml, {case})
            check(passed)
            for item in bad:
                with self.subTest(item=item), self.assertRaises(ValueError):
                    check(item)


if __name__ == "__main__":
    unittest.main()
