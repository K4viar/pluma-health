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
