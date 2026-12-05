from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from sidecar import inference_device


class InferenceDeviceTests(unittest.TestCase):
    def test_cpu_when_cuda_unavailable_without_querying_bf16(self):
        cuda = SimpleNamespace(is_available=Mock(return_value=False), is_bf16_supported=Mock())
        self.assertEqual(inference_device(SimpleNamespace(cuda=cuda)), "cpu")
        cuda.is_bf16_supported.assert_not_called()

    def test_cpu_when_cuda_does_not_support_bf16(self):
        cuda = SimpleNamespace(is_available=lambda: True, is_bf16_supported=lambda: False)
        self.assertEqual(inference_device(SimpleNamespace(cuda=cuda)), "cpu")

    def test_cuda_when_bf16_available(self):
        cuda = SimpleNamespace(is_available=lambda: True, is_bf16_supported=lambda: True)
        self.assertEqual(inference_device(SimpleNamespace(cuda=cuda)), "cuda")
