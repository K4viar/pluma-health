import io
import json
import socket
import sys
import time
import types
import unittest
from unittest.mock import patch

import ocr_sidecar


class FakeImage:
    size = (100, 100)
    n_frames = 1
    mode = "L"

    def convert(self, _mode):
        return self

    def close(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class WorkerDocumentTests(unittest.TestCase):
    def run_worker(self, media_type, contents):
        events = {
            "pdf_opens": 0,
            "engine_inits": 0,
            "images": 0,
            "clears": 0,
            "classifier_clears": 0,
            "grayscale_renders": 0,
        }
        emitted = []

        class FakeEngine:
            def __enter__(self):
                events["engine_inits"] += 1
                return self

            def __exit__(self, *_args):
                return False

            def SetImage(self, _image):
                events["images"] += 1

            def GetUTF8Text(self):
                return f"Laudo sintético página {events['images']} (≤ 1,2 mg/dL, μg)"

            def Clear(self):
                events["clears"] += 1

            def ClearAdaptiveClassifier(self):
                events["classifier_clears"] += 1

        class FakeBitmap:
            def to_pil(self):
                return FakeImage()

            def close(self):
                pass

        class FakePage:
            def get_size(self):
                return (612, 792)

            def render(self, scale, grayscale=False):
                if grayscale:
                    events["grayscale_renders"] += 1
                return FakeBitmap()

            def close(self):
                pass

        class FakePdf:
            raw = object()

            def __enter__(self):
                events["pdf_opens"] += 1
                return self

            def __exit__(self, *_args):
                return False

            def __len__(self):
                return 3

            def __getitem__(self, _index):
                return FakePage()

        pil = types.ModuleType("PIL")
        pil.Image = types.SimpleNamespace(
            MAX_IMAGE_PIXELS=None,
            DecompressionBombWarning=UserWarning,
            open=lambda *_a, **_k: FakeImage(),
        )
        pil.ImageOps = types.SimpleNamespace(exif_transpose=lambda image: image)
        tesserocr = types.ModuleType("tesserocr")
        tesserocr.PyTessBaseAPI = lambda **_kwargs: FakeEngine()
        tesserocr.PSM = types.SimpleNamespace(AUTO=3)
        pdfium = types.ModuleType("pypdfium2")
        pdfium.PdfDocument = lambda _contents: FakePdf()
        pdfium.raw = types.SimpleNamespace(FPDF_GetDocPermissions=lambda _raw: 0x10)

        stdin = types.SimpleNamespace(buffer=io.BytesIO(contents))
        with patch.dict(
            sys.modules, {"PIL": pil, "tesserocr": tesserocr, "pypdfium2": pdfium}
        ), patch.object(ocr_sidecar, "limit_worker_memory", lambda: None), patch.object(
            sys, "stdin", stdin
        ):
            ocr_sidecar.worker("modelo-sintetico", media_type, emitted.append)
        return events, emitted

    def test_pdf_document_opens_parser_and_engine_once_for_all_pages(self):
        events, emitted = self.run_worker("application/pdf", b"%PDF-sintetico")
        self.assertEqual(
            events,
            {
                "pdf_opens": 1,
                "engine_inits": 1,
                "images": 3,
                "clears": 3,
                "classifier_clears": 3,
                "grayscale_renders": 3,
            },
        )
        self.assertEqual([page["page"] for page in emitted], [1, 2, 3])
        self.assertTrue(all(page["count"] == 3 for page in emitted))
        self.assertIn("página 2", emitted[1]["text"])

    def test_emit_page_utf8_preserves_portuguese_accents_and_lab_symbols(self):
        raw = io.BytesIO()
        payload = {"count": 1, "page": 1, "text": "Creatinina ≤ 1,2 mg/dL · μg/L · Ação", "blocks": ["Ação"]}
        ocr_sidecar.emit_page_utf8(payload, stream=raw)
        decoded = json.loads(raw.getvalue().decode("utf-8"))
        self.assertEqual(decoded, payload)

    def test_image_document_emits_one_page(self):
        events, emitted = self.run_worker("image/png", b"png-sintetico")
        self.assertEqual(events["engine_inits"], 1)
        self.assertEqual(len(emitted), 1)
        self.assertEqual(emitted[0]["count"], 1)


class FakeChild:
    def __init__(self, lines, returncode=0, block=False):
        self.stdin = io.BytesIO()
        self.stdout = BlockingStdout(lines) if block else io.BytesIO(b"".join(lines))
        self.returncode = returncode
        self.killed = False
        self._poll = None if block else returncode

    def poll(self):
        return self._poll

    def wait(self, timeout=None):
        self._poll = self.returncode
        return self.returncode

    def kill(self):
        self.killed = True
        self._poll = -9
        self.returncode = -9
        if isinstance(self.stdout, BlockingStdout):
            self.stdout.release()


class BlockingStdout:
    def __init__(self, lines):
        self.lines = list(lines)
        self.released = False

    def readline(self, _limit=-1):
        if self.lines:
            return self.lines.pop(0)
        while not self.released:
            time.sleep(0.01)
        return b""

    def release(self):
        self.released = True

    def close(self):
        self.release()


def page_line(page, count):
    return (
        json.dumps(
            {"count": count, "page": page, "text": f"Página {page}", "blocks": [f"Página {page}"]}
        ).encode()
        + b"\n"
    )


class CollectDocumentTests(unittest.TestCase):
    def setUp(self):
        self.client, self.peer = socket.socketpair()

    def tearDown(self):
        self.client.close()
        self.peer.close()

    def test_collects_pages_in_order_from_one_child(self):
        child = FakeChild([page_line(1, 3), page_line(2, 3), page_line(3, 3)])
        result = ocr_sidecar.collect_document_pages(child, b"%PDF-x", self.client)
        self.assertEqual([page["page"] for page in result["pages"]], [1, 2, 3])
        self.assertFalse(child.killed)

    def test_page_watchdog_kills_a_stuck_child(self):
        child = FakeChild([page_line(1, 3)], block=True)
        with self.assertRaises(ValueError):
            ocr_sidecar.collect_document_pages(child, b"%PDF-x", self.client, page_timeout=0.2)
        self.assertTrue(child.killed)

    def test_disconnect_kills_the_child(self):
        child = FakeChild([], block=True)
        self.peer.close()
        with self.assertRaises(ValueError):
            ocr_sidecar.collect_document_pages(child, b"%PDF-x", self.client, page_timeout=30)
        self.assertTrue(child.killed)

    def test_nonzero_child_exit_fails_the_document(self):
        child = FakeChild([page_line(1, 1)], returncode=1)
        with self.assertRaises(ValueError):
            ocr_sidecar.collect_document_pages(child, b"png", self.client)


if __name__ == "__main__":
    unittest.main()
