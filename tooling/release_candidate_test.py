"""Synthetic platform artifacts; the fake gh below only allows reads."""
import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import release_candidate as c

TAG, SHA, OTHER = "v1.2.3-alpha.2", "a" * 40, "b" * 40


class CandidateTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.windows, self.apk = c.assets(TAG)
        self.binaries = {self.windows: b"fake installer", self.apk: b"fake signed APK"}
        self.published = dict(self.binaries)
        self.state = "missing"
        self.android_sha = SHA
        self.gate = "success"
        self.manual = False
        self.bad_sum = False
        self.offline = False
        self.wrong_event = False
        self.move = False
        self.tag_reads = 0
        self.remote_manifest = None
        self.provenance = None

    def checksums(self, files):
        return b"".join(c.line(c.hashlib.sha256(data).hexdigest(), name) for name, data in sorted(files.items()))

    def gh(self, *args):
        args = tuple(map(str, args))
        if args[0] == "api":
            url = args[-1].removeprefix("repos/" + c.REPO + "/")
            if url.startswith("git/ref/tags/"):
                self.tag_reads += 1
                return json.dumps({"object": {"type": "tag", "sha": OTHER}})
            if url.startswith("git/tags/"):
                return json.dumps({"object": {"type": "commit", "sha": OTHER if self.move and self.tag_reads > 1 else SHA}})
            if url.endswith("/jobs?per_page=100"):
                return json.dumps([{"jobs": [{"name": "release-gate", "conclusion": self.gate}]}])
            idx = int(url.rsplit("/", 1)[-1]) - 1
            manual = idx == 2 and self.manual
            return json.dumps({
                "repository": {"full_name": c.REPO}, "head_repository": {"full_name": c.REPO},
                "path": ".github/workflows/" + c.WORKFLOWS[idx], "conclusion": "success",
                "status": "completed", "head_sha": OTHER if manual else SHA,
                "head_branch": "main" if manual else TAG, "run_attempt": 1,
                "event": "pull_request" if self.wrong_event else "workflow_dispatch" if manual else "push",
            })
        if args[:2] == ("release", "view"):
            if self.state == "missing" or self.offline:
                raise subprocess.CalledProcessError(1, args, stderr="HTTP 503" if self.offline else "release not found")
            names = [*self.published, "SHA256SUMS.txt"]
            if self.provenance is not None:
                names.append("candidate.json")
            return json.dumps({"isDraft": self.state == "draft", "tagName": TAG,
                               "assets": [{"name": name} for name in names]})
        if args[:2] == ("release", "download"):
            name = args[args.index("--pattern") + 1]
            if name == "SHA256SUMS.txt":
                data = self.remote_manifest or self.checksums(self.published)
            elif name == "candidate.json":
                data = json.dumps(self.provenance).encode("ascii")
            else:
                data = self.published.get(name)
            if data is None:
                raise subprocess.CalledProcessError(1, args, stderr="asset not found")
            (Path(args[-1]) / name).write_bytes(data)
            return ""
        if args[:2] == ("run", "download"):
            p = Path(args[-1])
            p.mkdir()
            name, checksum, source = ((self.windows, "SHA256SUMS-desktop-windows-x64.txt", SHA) if args[2] == "2"
                                      else (self.apk, "SHA256SUMS-android.txt", self.android_sha))
            (p / name).write_bytes(self.binaries[name])
            (p / "source.txt").write_text(f"{TAG}\n{source}\n", encoding="ascii")
            (p / checksum).write_bytes(self.checksums({name: b"wrong" if self.bad_sum else self.binaries[name]}))
            return ""
        self.fail(f"Unexpected gh operation: {args!r}")

    def execute(self, *args):
        with patch.object(c, "gh", self.gh), patch.object(sys, "argv", ["release_candidate.py", *map(str, args)]), contextlib.redirect_stdout(io.StringIO()) as buf:
            c.main()
            return buf.getvalue()

    def prepare(self):
        return self.execute("prepare", TAG, "1", "2", "3", "--out", self.root / "candidate")

    def test_candidate_complete_then_repeat_identical_publication(self):
        self.assertIn("retain", self.prepare())
        p = self.root / "candidate"
        self.assertEqual((p / "SHA256SUMS.txt").read_bytes(), self.checksums(self.binaries))
        self.assertEqual(json.loads((p / "candidate.json").read_text())["commit"], SHA)
        self.state = "draft"
        self.assertIn("draft", self.prepare())
        self.state = "published"
        self.provenance = json.loads((p / "candidate.json").read_text())
        self.assertIn("published assets and provenance identical", self.prepare())
        self.assertEqual(sorted(x.name for x in p.iterdir()), sorted([self.windows, self.apk, "candidate.json", "SHA256SUMS.txt"]))

    def test_reject_changed_rebuild_and_mismatched_combined_checksum(self):
        self.state = "published"
        self.published[self.apk] += b"changed"
        with self.assertRaisesRegex(ValueError, "new version"):
            self.prepare()
        self.published = dict(self.binaries)
        self.remote_manifest = self.checksums({self.apk: b"wrong", self.windows: self.binaries[self.windows]})
        with self.assertRaisesRegex(ValueError, "new version"):
            self.prepare()
        self.assertFalse((self.root / "candidate").exists())

    def test_extra_assets_and_false_provenance_are_rejected(self):
        self.state = "published"
        obsolete = {**self.published, "obsolete.exe": b"stale"}
        self.remote_manifest = self.checksums(obsolete)
        with self.assertRaisesRegex(ValueError, "combined manifest"):
            self.prepare()
        self.remote_manifest = None
        self.published = obsolete
        with self.assertRaisesRegex(ValueError, "asset set"):
            self.prepare()
        self.published.pop("obsolete.exe")
        self.provenance = {
            "repository": c.REPO, "tag": TAG, "commit": OTHER,
            "sha256": {name: c.hashlib.sha256(data).hexdigest()
                       for name, data in self.published.items()},
        }
        with self.assertRaisesRegex(ValueError, "provenance"):
            self.prepare()
        directory = self.root / "signed"
        self.gh("run", "download", "3", "--dir", directory)
        with self.assertRaisesRegex(ValueError, "provenance"):
            self.execute("check-android", TAG, SHA, directory)
        self.provenance.update(commit=SHA, tag="v9.9.9-alpha")
        with self.assertRaisesRegex(ValueError, "provenance"):
            self.prepare()
        self.provenance["tag"] = TAG
        self.assertIn("Windows bytes unchecked", self.execute("check-android", TAG, SHA, directory))
        self.assertIn("published assets and provenance identical", self.prepare())
        self.assertFalse((self.root / "candidate").exists())

    def test_legacy_matches_are_never_staged(self):
        self.state = "published"
        self.assertIn("provenance unavailable; no operation", self.prepare())
        self.assertFalse((self.root / "candidate").exists())
        directory = self.root / "signed"
        self.gh("run", "download", "3", "--dir", directory)
        self.assertIn("Windows bytes and provenance unverified", self.execute("check-android", TAG, SHA, directory))

    def test_wrong_source_gate_inputs_and_unavailable_github_fail_closed(self):
        for key, value, problem in (("android_sha", OTHER, "source"), ("bad_sum", True, "Checksum"),
                                    ("wrong_event", True, "source"), ("gate", "skipped", "gate"),
                                    ("move", True, "moved")):
            with self.subTest(key=key), patch.object(self, key, value), self.assertRaisesRegex(ValueError, problem):
                self.tag_reads = 0
                self.prepare()
        self.offline = True
        with self.assertRaises(subprocess.CalledProcessError):
            self.prepare()
        self.assertFalse((self.root / "candidate").exists())

    def test_manual_android_checked_against_source_and_remote_bytes(self):
        self.manual = True
        self.assertIn("retain", self.prepare())
        directory = self.root / "signed"
        self.gh("run", "download", "3", "--dir", directory)
        self.state = "published"
        self.assertIn("no operation", self.execute("check-android", TAG, SHA, directory))
        self.published.pop(self.apk)
        with self.assertRaisesRegex(ValueError, "missing or ambiguous"):
            self.execute("check-android", TAG, SHA, directory)
        with self.assertRaisesRegex(ValueError, "no longer matches"):
            self.execute("check-android", TAG, OTHER, directory)


if __name__ == "__main__":
    unittest.main()
