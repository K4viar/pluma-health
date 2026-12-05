import asyncio
from contextlib import contextmanager, nullcontext
import json
from math import isfinite
import os
from pathlib import Path
from time import monotonic
from streaming_state import MAX_SEGMENT_FRAMES


def load_funnel_config():
    here = Path(__file__).resolve().parent
    source = here / "funnel1-defaults.json"
    if not source.is_file():
        source = here.parent.parent / "packages/contracts/src/realtime/funnel1-defaults.json"
    defaults = json.loads(source.read_text(encoding="utf-8"))
    overrides = json.loads(os.environ.get("PEP_LOCAL_FUNNEL1_CONFIG", "{}"))
    if not isinstance(overrides, dict) or overrides.keys() - defaults.keys():
        raise ValueError("Configuração do Funil 1 inválida.")
    config = {**defaults, **overrides}
    if (
        any(type(v) not in (int, float) or not isfinite(v) or v < 0 for v in config.values())
        or type(config["beamSize"]) is not int or config["beamSize"] < 1
        or config["confThreshold"] > 1 or config["collapseConfThreshold"] > 1
    ):
        raise ValueError("Configuração do Funil 1 inválida.")
    return config


class RefinementDecoder:
    def __init__(self, asr, config):
        self.asr = asr
        self.config = config
        self.decoder = None

    def _load(self):
        from omegaconf import OmegaConf

        asr = self.asr
        cfg = OmegaConf.merge(OmegaConf.to_container(asr.decoding.cfg), {
            "strategy": "malsd_batch", "compute_timestamps": True,
            "beam": {"beam_size": self.config["beamSize"], "score_norm": True, "return_best_hypothesis": False},
            "confidence_cfg": {
                "preserve_frame_confidence": True, "preserve_token_confidence": True,
                "preserve_word_confidence": True, "exclude_blank": True, "aggregation": "min",
                "method_cfg": {"name": "entropy", "entropy_type": "gibbs", "alpha": 1.0, "entropy_norm": "lin"},
            },
        })
        decoder = type(asr.decoding)(decoding_cfg=cfg, decoder=asr.decoder, joint=asr.joint, tokenizer=asr.tokenizer)
        decoder.set_strip_lang_tags(True)
        return decoder

    def __call__(self, event, tensor, indices, lease=None):
        import torch
        from refinement import refine_segment

        with lease if lease is not None else nullcontext(), torch.inference_mode():
            if self.decoder is None:
                self.decoder = self._load()
            encoded = tensor.unsqueeze(0).to(device=self.asr.device, dtype=torch.float32)
            lengths = torch.tensor([encoded.shape[-1]], device=encoded.device, dtype=torch.int64)
            amp = torch.amp.autocast("cuda", dtype=torch.bfloat16) if encoded.device.type == "cuda" else nullcontext()
            with amp:
                hypotheses, = self.decoder.rnnt_decoder_predictions_tensor(encoded, lengths, return_hypotheses=True)
                self.decoder.compute_confidence(hypotheses)
            rows = [{
                "text": h.text,
                "score": float(h.score),
                "token_ids": h.y_sequence.tolist(),
                "word_confidence": [float(c) for c in h.word_confidence],
                "word_offsets": [{
                    "word": word["word"],
                    "start_offset": int(word["start_offset"]),
                    "end_offset": int(word["end_offset"]),
                } for word in h.timestamp["word"]],
            } for h in hypotheses]
        return refine_segment(event, rows, indices, self.config)


class RefinementQueue:
    def __init__(self, decoder, gpu, worker, emit, beam_size, *, timeout_ms=2500, drain_ms=2500):
        self.decoder = decoder
        self.gpu = gpu
        self.worker = worker
        self.emit = emit
        self.beam_size = beam_size
        self.timeout = timeout_ms / 1000
        self.drain_timeout = drain_ms / 1000
        self.pending = {}
        self.queued_frames = 0

    def _error(self, stage, reason):
        print(json.dumps({"type": "nemotron.refinement_error", "stage": stage, "error": reason[:64]}), flush=True)

    def _result(self, final, start, result=None):
        fallback = result is None
        if fallback:
            result = {**final, "kind": "refined", "revision": final["revision"] + 1, "uncertainties": []}
        return {**result, "refinementMeta": {
            "beamSize": self.beam_size, "latencyMs": (monotonic() - start) * 1000, "fallbackUsed": fallback,
        }}

    async def submit(self, final, tensor, indices):
        start = monotonic()
        frames = len(indices)
        if tensor is None or self.queued_frames + frames > 4 * MAX_SEGMENT_FRAMES or len(self.pending) >= 64:
            self._error("queue", "missing_frames" if tensor is None else "queue_full")
            await self.emit(self._result(final, start))
            return
        task = asyncio.create_task(self._run(final, tensor, indices, start))
        self.pending[task] = (final, start)
        self.queued_frames += frames

        def completed(future):
            self.queued_frames -= frames
            self.pending.pop(future, None)
            if not future.cancelled():
                future.exception()

        task.add_done_callback(completed)

    async def _run(self, final, tensor, indices, start):
        result = None
        try:
            async with asyncio.timeout(None) as budget:
                await self.worker.acquire()
                lease = self.gpu.refinement()
                loop = asyncio.get_running_loop()
                active = True

                def start_budget():
                    if active:
                        budget.reschedule(loop.time() + self.timeout)

                @contextmanager
                def decode_lease():
                    with lease:
                        loop.call_soon_threadsafe(start_budget)
                        yield

                future = asyncio.create_task(asyncio.to_thread(self.decoder, final, tensor, indices, decode_lease()))

                def release(finished):
                    self.worker.release()
                    if not finished.cancelled():
                        finished.exception()

                future.add_done_callback(release)
                try:
                    result = await asyncio.shield(future)
                finally:
                    active = False
                    lease.cancel()
        except Exception as error:
            self._error("decode", type(error).__name__)
        task = asyncio.current_task()
        self.pending[task] = None
        await self.emit(self._result(final, start, result))

    async def drain(self):
        if not self.pending:
            return
        end = monotonic() + self.drain_timeout
        send_budget = min(0.025, self.drain_timeout / 4)
        _, overdue = await asyncio.wait(tuple(self.pending), timeout=self.drain_timeout - send_budget)
        flushing = set()
        for task in overdue:
            job = self.pending.get(task)
            task.cancel()
            self._error("drain", "drain_timeout")
            if job is not None:
                flushing.add(asyncio.create_task(self.emit(self._result(*job))))
        if flushing or overdue:
            done, blocked = await asyncio.wait(flushing | overdue, timeout=max(0, end - monotonic()))
            for task in done:
                if not task.cancelled():
                    task.exception()
            for task in blocked:
                task.cancel()

    async def close(self):
        tasks = list(self.pending)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
