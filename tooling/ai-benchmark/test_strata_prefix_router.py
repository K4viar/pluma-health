"""Unit tests for the isolated router candidate (no Strata install/GPU required)."""
import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "strata_prefix_router", Path(__file__).with_name("strata-prefix-router.py")
)
router = importlib.util.module_from_spec(spec)
spec.loader.exec_module(router)


class CandidateRoutingTests(unittest.TestCase):
    def setUp(self):
        class Engine:
            inkling_engine = True
            info = {"shared_prefix": "1"}

            def __init__(self):
                self.slot_held = [[1] * 600, [2] * 600]
                self.slot_prompt = [[1] * 600, [2] * 600]

            def _slot_prefix(self, slot, prompt, agreed):
                return 10 if slot == 0 else 0

            def generate_batched(self, ids, max_new, sampling, cancel, embeddings=None):
                yield [self._slot_prefix(slot, ids, {}) for slot in range(2)]

        router.install_candidate_router(Engine)
        self.engine = Engine()

    def scores(self, prompt, pin, embeddings=None):
        return next(self.engine.generate_batched(
            prompt, 1, {"strata_prefix": {"tokens": pin}}, None, embeddings
        ))

    def test_matching_explicit_prefix_beats_unrelated_slot(self):
        self.assertEqual(self.scores([2] * 550 + [3], 550), [10, 550])

    def test_candidate_rejects_changed_or_short_prefix(self):
        self.assertEqual(self.scores([2] * 549 + [3, 4], 550), [10, 0])
        self.assertEqual(self.scores([2] * 550, 500), [10, 0])
        self.assertEqual(self.scores([2] * 550, 550), [10, 0])

    def test_candidate_disabled_for_unsupported_engine_and_embeddings(self):
        self.assertEqual(self.scores([2] * 550 + [3], 550, "images"), [10, 0])
        self.engine.info = {"shared_prefix": "0"}
        self.assertEqual(self.scores([2] * 550 + [3], 550), [10, 0])

    def test_no_candidate_for_unoccupied_slot(self):
        self.engine.slot_held[1] = []
        self.assertEqual(self.scores([2] * 550 + [3], 550), [10, 0])

    def test_pin_is_request_local_and_restored_after_generator_close(self):
        stream = self.engine.generate_batched(
            [2] * 550 + [3], 1, {"strata_prefix": {"tokens": 550}}, None
        )
        self.assertEqual(next(stream), [10, 550])
        stream.close()
        self.assertEqual(self.engine._slot_prefix(1, [2] * 550 + [3], {}), 0)


if __name__ == "__main__":
    unittest.main()
