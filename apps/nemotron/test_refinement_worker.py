import asyncio
import json
import os
from threading import Event
from types import SimpleNamespace
import unittest
from unittest.mock import patch

import sidecar
from refinement_worker import RefinementQueue
from streaming_state import GpuScheduler, MAX_SEGMENT_FRAMES


def final(segment):
    return {
        "kind": "final", "speakerId": "1", "segmentId": str(segment), "revision": 2,
        "startedAtMs": 0, "endedAtMs": 800, "text": "fala original",
    }


class TestRefinementQueue(unittest.IsolatedAsyncioTestCase):
    async def test_streaming_backlog_does_not_use_the_decode_budget(self):
        gpu = GpuScheduler()
        sent = asyncio.get_running_loop().create_future()

        def decode(event, tensor, indices, lease):
            with lease:
                return {**event, "kind": "refined", "revision": 3, "uncertainties": []}

        async def emit(event):
            sent.set_result(event)

        queue = RefinementQueue(decode, gpu, asyncio.Semaphore(1), emit, 4, timeout_ms=15)
        with gpu.streaming():
            await queue.submit(final(1), object(), (0,))
            await asyncio.sleep(0.05)
            self.assertFalse(sent.done())
        self.assertFalse((await asyncio.wait_for(sent, 1))["refinementMeta"]["fallbackUsed"])
        await queue.close()

    async def test_short_segment_burst_fits_and_retained_frames_stay_bounded(self):
        sent = []
        async def emit(event):
            sent.append(event)

        queue = RefinementQueue(None, GpuScheduler(), asyncio.Semaphore(0), emit, 4)
        for index in range(12):
            await queue.submit(final(index), object(), (100,))
        self.assertEqual(sent, [])
        for index in range(4):
            await queue.submit(final(12 + index), object(), range(MAX_SEGMENT_FRAMES))
        self.assertEqual([event["segmentId"] for event in sent], ["15"])
        self.assertTrue(sent[0]["refinementMeta"]["fallbackUsed"])
        await queue.close()
        self.assertEqual(queue.queued_frames, 0)

    async def test_segment_timeout_and_blocked_socket_cannot_hold_finish(self):
        gpu = GpuScheduler()
        sent = asyncio.Event()
        release_decoder = Event()

        def decode(event, tensor, indices, lease):
            with lease:
                release_decoder.wait(1)

        async def blocked_send(event):
            self.assertTrue(event["refinementMeta"]["fallbackUsed"])
            sent.set()
            await asyncio.Future()

        queue = RefinementQueue(decode, gpu, asyncio.Semaphore(1), blocked_send, 4,
                                timeout_ms=10, drain_ms=30)
        try:
            await queue.submit(final(1), object(), (0,))
            await asyncio.wait_for(sent.wait(), 1)
            await asyncio.wait_for(queue.drain(), 0.25)
        finally:
            release_decoder.set()
            await queue.close()

    async def test_finish_deadline_releases_waiting_job_and_emits_greedy(self):
        gpu = GpuScheduler()
        entered = []
        sent = []

        def decode(event, tensor, indices, lease):
            with lease:
                entered.append(event)

        async def emit(event):
            sent.append(event)

        worker = asyncio.Semaphore(1)
        queue = RefinementQueue(decode, gpu, worker, emit, 4, timeout_ms=1000, drain_ms=10)
        with gpu.streaming():
            await queue.submit(final(1), object(), (0,))
            await asyncio.wait_for(queue.drain(), 1)
            await asyncio.wait_for(worker.acquire(), 1)
        self.assertEqual(entered, [])
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["text"], "fala original")
        self.assertTrue(sent[0]["refinementMeta"]["fallbackUsed"])

    async def test_websocket_continues_interims_and_finals_after_beam_error(self):
        from websockets.asyncio.client import connect

        class Streaming:
            def __init__(self, *models, gpu, refinement_enabled):
                self.gpu = gpu
                self.sequence = 0

            def accept(self, frame):
                return SimpleNamespace(lease=self.gpu.streaming(), finish=frame is None)

            def process(self, work, collect):
                with work.lease:
                    if work.finish:
                        return []
                    self.sequence += 1
                    event = final(self.sequence)
                    interim = {**event, "kind": "interim", "updatedAtMs": 400, "revision": 1}
                    del interim["endedAtMs"]
                    collect(event, object(), (0,))
                    return [interim, event]

        class Decoder:
            def __init__(self, asr, config):
                self.config = config

            def __call__(self, event, tensor, indices, lease):
                with lease:
                    if event["segmentId"] == "1":
                        raise ValueError("falha sintética")
                    return {**event, "kind": "refined", "revision": 3, "text": "segunda fala", "uncertainties": []}

        ready = asyncio.get_running_loop().create_future()
        def status(kind, **fields):
            if kind == "nemotron.ready":
                ready.set_result(fields["port"])

        with patch.object(sidecar, "LiveSession", Streaming), patch.object(sidecar, "RefinementDecoder", Decoder), \
             patch.object(sidecar, "write_status", status), patch.dict(os.environ, {"PEP_LOCAL_REFINEMENT_ENABLED": "1"}):
            asr = SimpleNamespace(device=SimpleNamespace(type="cpu"))
            task = asyncio.create_task(sidecar.run_server("test", (asr, None, None)))
            try:
                port = await asyncio.wait_for(ready, 3)
                async with connect(f"ws://127.0.0.1:{port}/transcribe", additional_headers={"Authorization": "Bearer test"}) as ws:
                    self.assertEqual(json.loads(await asyncio.wait_for(ws.recv(), 3)), {"kind": "ready"})
                    for segment in ("1", "2"):
                        await ws.send(bytes(8000))
                        events = [json.loads(await asyncio.wait_for(ws.recv(), 3)) for _ in range(3)]
                        self.assertEqual([row["kind"] for row in events], ["interim", "final", "refined"])
                        self.assertTrue(all(row["segmentId"] == segment for row in events))
                        self.assertEqual(events[-1]["revision"], events[-2]["revision"] + 1)
                        self.assertEqual(events[-1]["refinementMeta"]["fallbackUsed"], segment == "1")
                        self.assertEqual(events[-1]["text"], "fala original" if segment == "1" else "segunda fala")
                    await ws.send('{"type":"finish"}')
                    self.assertEqual(json.loads(await asyncio.wait_for(ws.recv(), 3)), {"kind": "done"})
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
