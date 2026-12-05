from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from pii_sidecar import inference_device_and_dtype


class InferenceDeviceTests(unittest.TestCase):
    def test_cpu_without_cuda_and_cuda_precision_selection(self):
        for available, bf16, device, dtype in (
            (False, False, "cpu", "float32"),
            (True, False, "cuda", "float16"),
            (True, True, "cuda", "bfloat16"),
        ):
            with self.subTest(available=available, bf16=bf16):
                cuda = SimpleNamespace(is_available=lambda: available, is_bf16_supported=Mock(return_value=bf16))
                torch = SimpleNamespace(cuda=cuda, float32="float32", float16="float16", bfloat16="bfloat16")
                self.assertEqual(inference_device_and_dtype(torch), (device, dtype))
                if not available:
                    cuda.is_bf16_supported.assert_not_called()
