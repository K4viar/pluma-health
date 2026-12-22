import os
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

from pii_sidecar import (
    inference_device_and_dtype, find_context_spans, IDENTITY_LABEL_RE,
    RECORD_LABEL_RE, expand_token_boundaries,
)


class InferenceDeviceTests(unittest.TestCase):
    def test_cpu_is_default_even_with_cuda(self):
        cuda = SimpleNamespace(is_available=Mock(return_value=True), is_bf16_supported=Mock(return_value=True))
        torch = SimpleNamespace(cuda=cuda, float32="float32", float16="float16", bfloat16="bfloat16")
        with patch.dict(os.environ, {"PLUMA_PII_DEVICE": "cpu"}):
            self.assertEqual(inference_device_and_dtype(torch), ("cpu", "float32"))
        cuda.is_available.assert_not_called()

    def test_explicit_cuda_override_and_fallback(self):
        for available, bf16, device, dtype in (
            (False, False, "cpu", "float32"),
            (True, False, "cuda", "float16"),
            (True, True, "cuda", "bfloat16"),
        ):
            with self.subTest(available=available, bf16=bf16), patch.dict(os.environ, {"PLUMA_PII_DEVICE": "cuda"}):
                cuda = SimpleNamespace(is_available=lambda: available, is_bf16_supported=Mock(return_value=bf16))
                torch = SimpleNamespace(cuda=cuda, float32="float32", float16="float16", bfloat16="bfloat16")
                self.assertEqual(inference_device_and_dtype(torch), (device, dtype))
                if not available:
                    cuda.is_bf16_supported.assert_not_called()


class IdentifierSpanTests(unittest.TestCase):
    def test_context_names_across_plain_and_serialized_whitespace(self):
        for text in ["Ágata\nPessoa", "AGATA   PESSOA", r"Agata\nPessoa"]:
            spans = find_context_spans(text, {"patientNames": ["Ágata Pessoa"]})
            self.assertEqual(spans, [(0, len(text), "name")])

    def test_explicit_identity_labels_and_subword_boundaries(self):
        for text, expected in [
            ("Acompanhante Inventada Pessoa Verde, telefone", "Inventada Pessoa Verde"),
            ("Dr. Nome Teste Inventado registrou tosse.", "Nome Teste Inventado"),
            ("Meu acompanhante é Pessoa Fictícia Índigo.", "Pessoa Fictícia Índigo"),
        ]:
            self.assertEqual(IDENTITY_LABEL_RE.search(text).group("name"), expected)
        self.assertIsNone(IDENTITY_LABEL_RE.search("Paciente refere tosse e dispneia."))
        self.assertIsNone(IDENTITY_LABEL_RE.search("Paciente: tosse seca e falta de ar."))
        self.assertIsNone(IDENTITY_LABEL_RE.search("Nome do exame: hemograma completo."))
        self.assertEqual(RECORD_LABEL_RE.search("Prontuário fictício TESTE-PAC-00123; tosse.").group("identifier"), "TESTE-PAC-00123")
        text = "Nome Fictícia"
        self.assertEqual(expand_token_boundaries(text, 9, 12, "name"), (5, len(text), "name"))


class AdmissionAndMicrobatchTests(unittest.TestCase):
    def test_admission_gate_refuses_beyond_capacity(self):
        from pii_sidecar import AdmissionGate, AdmissionRefused

        gate = AdmissionGate(capacity=2)
        first = gate.acquire(timeout=0)
        second = gate.acquire(timeout=0)
        with self.assertRaises(AdmissionRefused):
            gate.acquire(timeout=0.05)
        first.release()
        third = gate.acquire(timeout=0)
        second.release()
        third.release()

    def test_thread_limit_is_capped_and_configurable(self):
        from pii_sidecar import pii_thread_limit

        self.assertEqual(pii_thread_limit({}, cpu_count=16), 4)
        self.assertEqual(pii_thread_limit({}, cpu_count=4), 3)
        self.assertEqual(pii_thread_limit({}, cpu_count=1), 1)
        self.assertEqual(pii_thread_limit({"PLUMA_PII_THREADS": "2"}, cpu_count=16), 2)
        self.assertEqual(pii_thread_limit({"PLUMA_PII_THREADS": "x"}, cpu_count=8), 4)

    def test_pad_windows_only_extends_to_longest_window(self):
        from pii_sidecar import pad_windows

        padded = pad_windows(
            {"input_ids": [[1, 2, 3], [4]], "attention_mask": [[1, 1, 1], [1]]},
            pad_token_id=99,
        )
        self.assertEqual(padded["input_ids"], [[1, 2, 3], [4, 99, 99]])
        self.assertEqual(padded["attention_mask"], [[1, 1, 1], [1, 0, 0]])

    def test_microbatched_windows_preserve_entities_and_offsets(self):
        import contextlib
        from threading import Lock

        import pii_sidecar
        from pii_sidecar import OpenMedPiiEngine

        text = "Maria Silva; João Souza"
        # Two overlapping windows, as the tokenizer would emit for a long text.
        windows = {
            "input_ids": [[1, 2], [3, 4, 5]],
            "attention_mask": [[1, 1], [1, 1, 1]],
            "offset_mapping": [[(0, 5), (6, 11)], [(13, 17), (18, 23), (23, 23)]],
        }
        calls = []

        class FakeTensor:
            def __init__(self, data):
                self.data = data

            def to(self, _device):
                return self

        class FakeLogits:
            def __init__(self, rows):
                self.rows = rows

            def argmax(self, dim=-1):
                return self

            def cpu(self):
                return self

            def tolist(self):
                return self.rows

        def fake_model(**inputs):
            calls.append(inputs["input_ids"].data)
            # Label every real token as a first name; padding stays "O".
            rows = [
                [1 if token else 0 for token in row] for row in inputs["input_ids"].data
            ]
            return SimpleNamespace(logits=FakeLogits(rows))

        engine = OpenMedPiiEngine.__new__(OpenMedPiiEngine)
        engine.device = "cpu"
        engine.lock = Lock()
        engine.id2label = {0: "O", 1: "B-FIRSTNAME"}
        engine.torch = SimpleNamespace(
            inference_mode=contextlib.nullcontext,
            tensor=lambda data, dtype=None: FakeTensor(data),
            long="long",
        )
        engine.tokenizer = lambda *_a, **_k: {
            key: [list(window) for window in value] for key, value in windows.items()
        }
        engine.tokenizer.pad_token_id = 0
        engine.model = fake_model

        with patch.object(pii_sidecar, "WINDOW_MICROBATCH", 4):
            entities = engine.predict_text(text, {})
        # CPU runs one window at a time to avoid quadratic tail-padding overhead.
        self.assertEqual(len(calls), 2)
        self.assertEqual(
            {(entity["text"], entity["category"]) for entity in entities},
            {("Maria Silva", "name"), ("João Souza", "name")},
        )

        # An expired deadline aborts before running remaining microbatches and
        # never returns partial un-deidentified output.
        calls.clear()
        monotonic_values = iter([10.0, 10.0, 20.0])
        with (
            patch.object(pii_sidecar, "WINDOW_MICROBATCH", 4),
            patch.object(pii_sidecar.time, "monotonic", side_effect=lambda: next(monotonic_values)),
            self.assertRaises(pii_sidecar.InferenceDeadlineExceeded),
        ):
            engine.predict_text(text, {}, deadline=15.0)
        self.assertEqual(len(calls), 1)

    def test_select_window_microbatches_avoids_padding_short_tails(self):
        from pii_sidecar import select_window_microbatches

        self.assertEqual(select_window_microbatches([4096, 997], device="cpu", max_batch=4), [[0], [1]])
        self.assertEqual(select_window_microbatches([4096, 4096, 997], device="cuda", max_batch=4), [[0, 1], [2]])
        self.assertEqual(
            select_window_microbatches([4096, 4096, 4096, 4096, 4096], device="cuda", max_batch=4),
            [[0, 1, 2, 3], [4]],
        )
