import argparse
import asyncio
from collections import defaultdict
from contextlib import nullcontext
from hmac import compare_digest
from http import HTTPStatus
import json
import logging
import os
from pathlib import Path
import sys
from threading import Lock, Thread
from typing import NamedTuple

sys.path.insert(0, str(Path(__file__).resolve().parent))
from streaming_state import EncoderFrames, FRAME_MS, GpuScheduler, capture_encoder
from refinement_worker import RefinementDecoder, RefinementQueue, load_funnel_config


SAMPLE_RATE = 16_000
MAX_FRAME_BYTES = SAMPLE_RATE
MAX_RECORDING_SAMPLES = 120 * 60 * SAMPLE_RATE
MAX_SESSIONS = 5
SPEAKERS = 4
ATTENTION_CONTEXT = [56, 13]


def inference_device(torch):
    return "cuda" if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else "cpu"


def load_models(asr_path, diar_path):
    import torch

    device = inference_device(torch)
    use_amp = device == "cuda"

    from nemo.collections.asr.models import ASRModel, SortformerEncLabelModel
    from nemo.collections.asr.parts.utils.multispk_transcribe_utils import (
        configure_diar_streaming,
        validate_feature_frame_strides,
    )
    from nemo.collections.asr.modules import transformer_encoder_utils
    from torch.nn.attention.flex_attention import flex_attention
    # The pinned NeMo revision compiles CUDA attention through Inductor by default.
    # Use its eager FlexAttention path on every device; PyTorch's internal Dynamo
    # eager tracing must remain enabled, but no system C/CUDA compiler is needed.
    transformer_encoder_utils._get_flex_attention = lambda _tensor: flex_attention
    from nemo.core.connectors.save_restore_connector import SaveRestoreConnector
    from omegaconf import OmegaConf

    def restore(model_class, directory):
        connector = SaveRestoreConnector()
        connector.model_extracted_dir = str(directory)
        return model_class.restore_from(str(directory), map_location="cpu", save_restore_connector=connector).eval()

    asr = restore(ASRModel, asr_path)
    diar = restore(SortformerEncLabelModel, diar_path)
    asr.encoder.set_default_att_context_size(ATTENTION_CONTEXT)
    asr.set_inference_prompt("pt-BR")
    asr.decoding.set_strip_lang_tags(True)
    validate_feature_frame_strides(asr_model=asr, diar_model=diar)

    config = OmegaConf.create({
        "att_context_size": ATTENTION_CONTEXT,
        "batch_size": 1,
        "binary_diar_preds": True,
        "cache_gating": True,
        "cache_gating_buffer_size": 2,
        "deploy_mode": True,
        "diar_right_context": 0,
        "fifo_len": 264,
        "fix_prev_words_count": 5,
        "generate_realtime_scripts": False,
        "ignored_initial_frame_steps": 5,
        "log": False,
        "masked_asr": True,
        "max_num_of_spks": SPEAKERS,
        "parallel_speaker_strategy": True,
        "precision": "bf16" if use_amp else "32",
        "sent_break_sec": 1.0,
        "single_speaker_mode": False,
        "spkcache_len": None,
        "spkcache_update_period": 222,
        "streaming_mode": True,
        "target_lang": "pt-BR",
        "update_prev_words_sentence": 5,
        "use_amp": use_amp,
    })
    geometry = asr.encoder.streaming_cfg
    configure_diar_streaming(
        diar_model=diar,
        cfg=config,
        output_subsampling_factor=asr.encoder.subsampling_factor,
        diar_chunk_len=geometry.valid_out_len + geometry.cache_drop_size,
    )
    return asr.to(device=device), diar.to(device=device, dtype=torch.bfloat16 if use_amp else torch.float32), config


class SegmentEvents:
    def __init__(self):
        self.completed = defaultdict(int)
        self.active = {}

    def read(self, segments, duration, finish):
        sequences = defaultdict(int)
        for segment in segments:
            sequences[segment["speaker"]] += 1
        order = defaultdict(int)
        for segment in segments:
            speaker = segment["speaker"]
            order[speaker] += 1
            index = order[speaker]
            if index <= self.completed[speaker]:
                continue
            speaker_id = str(int(speaker.removeprefix("speaker_")) + 1)
            text = segment["words"].strip()
            start = max(0, min(duration, round(segment["start_time"] * 1000)))
            end = max(start, min(duration, round(segment["end_time"] * 1000)))
            key = (speaker, index)
            is_final = finish or index < sequences[speaker]
            previous, revision = self.active.get(key, (None, 0))
            value = (text, start, end)
            if not is_final and previous == value:
                continue
            if is_final:
                self.completed[speaker] = index
                self.active.pop(key, None)
            else:
                self.active[key] = (value, revision + 1)
            if text:
                yield {
                    "kind": "final" if is_final else "interim",
                    "speakerId": speaker_id,
                    "segmentId": f"{speaker_id}-{index}",
                    "revision": revision + 1,
                    "text": text,
                    "startedAtMs": start,
                    "endedAtMs" if is_final else "updatedAtMs": end,
                }


def frames(value):
    return value[-1] if isinstance(value, (list, tuple)) else value


class StreamingWork(NamedTuple):
    chunks: list
    samples: int
    finish: bool
    lease: object


class LiveSession:
    def __init__(self, asr, diar, config, *, gpu=None, refinement_enabled=None):
        from nemo.collections.asr.parts.utils.multispk_transcribe_utils import SpeakerTaggedASR
        from nemo.collections.asr.parts.utils.streaming_utils import CacheAwareStreamingAudioBuffer

        self.use_amp = config.use_amp
        self.streamer = SpeakerTaggedASR(config, asr, diar)
        self.buffer = CacheAwareStreamingAudioBuffer(asr, online_normalization=False, pad_and_drop_preencoded=True)
        geometry = asr.encoder.streaming_cfg
        self.input_hop = round(float(asr.cfg.preprocessor.window_stride) * SAMPLE_RATE)
        self.margin = (int(asr.cfg.preprocessor.n_fft) // 2 + self.input_hop - 1) // self.input_hop
        self.cache_frames = frames(geometry.pre_encode_cache_size)
        self.chunk_frames = frames(geometry.chunk_size)
        self.drop = geometry.drop_extra_pre_encoded
        self.width = (self.margin * 2 + self.cache_frames + self.chunk_frames) * self.input_hop
        self.shift = frames(geometry.shift_size) * self.input_hop
        self.pending = bytearray(2 * (self.margin + self.cache_frames) * self.input_hop)
        self.samples = 0
        self.processed = 0
        self.step = 0
        self.events = SegmentEvents()
        self.pcm_lock = Lock()
        self.gpu = gpu if gpu is not None else GpuScheduler()
        if refinement_enabled is None:
            refinement_enabled = os.environ.get("PEP_LOCAL_REFINEMENT_ENABLED", "1") == "1"
        self.encoder_frames = EncoderFrames() if refinement_enabled else None
        self.output_hop = geometry.valid_out_len
        self.finished = False

    def accept(self, message):
        finish = message is None
        with self.pcm_lock:
            if self.finished:
                raise ValueError("A sessão de áudio já foi encerrada.")
            if finish:
                self.finished = True
            else:
                samples = self.samples + len(message) // 2
                if samples > MAX_RECORDING_SAMPLES:
                    raise ValueError("Gravação longa demais.")
                self.samples = samples
                self.pending.extend(message)
                if len(self.pending) < 2 * self.width:
                    return None

            chunks = []
            while len(self.pending) >= 2 * self.width or (finish and self.processed < self.samples):
                frame = self.pending[:2 * self.width]
                del self.pending[:2 * self.shift]
                self.processed += self.shift
                chunks.append((frame, finish and self.processed >= self.samples))

            if finish:
                self.pending.clear()
            if chunks or finish:
                return StreamingWork(chunks, self.samples, finish, self.gpu.streaming())
            return None

    def process(self, work, on_segment=None):
        import numpy as np
        import torch

        bank = self.encoder_frames
        events = []
        try:
            with work.lease, torch.inference_mode():
                for pcm, last_chunk in work.chunks:
                    frame = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768.0
                    if frame.size < self.width:
                        frame = np.pad(frame, (0, self.width - frame.size))
                    features, lengths = self.buffer.preprocess_audio(frame)
                    features = features[:, :, self.margin:self.margin + self.cache_frames + self.chunk_frames]
                    lengths.fill_(features.shape[-1])
                    origin = self.step * self.output_hop
                    frame_samples = SAMPLE_RATE * FRAME_MS // 1000
                    valid = max(0, (work.samples + frame_samples - 1) // frame_samples - origin)
                    capture = capture_encoder(self.streamer, bank, origin, valid) if bank is not None else nullcontext()
                    amp = torch.amp.autocast("cuda", dtype=torch.bfloat16) if self.use_amp else nullcontext()
                    with capture, amp:
                        self.streamer.perform_parallel_streaming_stt_spk(
                            step_num=self.step,
                            chunk_audio=features,
                            chunk_lengths=lengths,
                            is_buffer_empty=last_chunk,
                            drop_extra_pre_encoded=self.drop,
                        )
                    self.step += 1
                states = self.streamer.instance_manager.batch_asr_states
                if states:
                    duration = work.samples * 1000 // SAMPLE_RATE
                    events.extend(self.events.read(states[0].seglsts, duration, work.finish))
            if bank is not None:
                for event in events:
                    if event["kind"] != "final":
                        continue
                    try:
                        tensor, indices = bank.take(
                            int(event["speakerId"]) - 1, event["startedAtMs"], event["endedAtMs"],
                        )
                        if on_segment is not None:
                            on_segment(event, tensor, indices)
                    except Exception as error:
                        write_status("nemotron.refinement_error", stage="handoff", error=type(error).__name__)
            return events
        finally:
            if bank is not None and work.finish:
                bank.clear()

    def advance(self, message=None, on_segment=None):
        work = self.accept(message)
        return self.process(work, on_segment) if work is not None else []


def write_status(event, **fields):
    print(json.dumps({"type": event, **fields}), flush=True)


def refinement_timeout(name):
    value = os.environ.get(name)
    if value is not None:
        try:
            ms = int(value)
            if 0 < ms <= 2**31 - 1:
                return ms
        except ValueError:
            pass
        write_status("nemotron.refinement_error", stage="configuration", error="invalid_timeout")
    return 2500


async def run_server(token, models):
    from websockets.asyncio.server import serve
    from websockets.exceptions import ConnectionClosed

    gpu = GpuScheduler()
    active = set()
    refinement_enabled = os.environ.get("PEP_LOCAL_REFINEMENT_ENABLED", "1") == "1"
    decoder = None
    if refinement_enabled:
        try:
            decoder = RefinementDecoder(models[0], load_funnel_config())
        except (OSError, TypeError, ValueError) as error:
            write_status("nemotron.refinement_error", stage="configuration", error=type(error).__name__)
            refinement_enabled = False
    worker = asyncio.Semaphore(1)

    def authorize(connection, request):
        if request.path != "/transcribe":
            return connection.respond(HTTPStatus.NOT_FOUND, "Rota desconhecida.\n")
        credentials = request.headers.get_all("Authorization")
        if len(credentials) != 1 or not compare_digest(credentials[0].encode(), f"Bearer {token}".encode()):
            return connection.respond(HTTPStatus.UNAUTHORIZED, "Acesso inválido.\n")
        return None

    async def handle(connection):
        if len(active) >= MAX_SESSIONS:
            await connection.send('{"kind":"error"}')
            await connection.close(1013)
            return
        active.add(connection)
        pending = None
        refinements = None
        try:
            session = LiveSession(*models, gpu=gpu, refinement_enabled=refinement_enabled)

            async def emit(event):
                await connection.send(json.dumps(event, ensure_ascii=False, allow_nan=False))

            if decoder is not None:
                refinements = RefinementQueue(decoder, gpu, worker, emit, decoder.config["beamSize"],
                                              timeout_ms=refinement_timeout("PEP_LOCAL_REFINEMENT_TIMEOUT_MS"),
                                              drain_ms=refinement_timeout("PEP_LOCAL_REFINEMENT_DRAIN_MS"))

            async def publish(work):
                captured = {}

                def collect(final, tensor, indices):
                    captured[final["segmentId"]] = (tensor, indices)

                events = await asyncio.to_thread(session.process, work, collect if refinements else None)
                for event in events:
                    await emit(event)
                    if refinements is not None and event["kind"] == "final":
                        await refinements.submit(event, *captured.pop(event["segmentId"], (None, ())))

            await emit({"kind": "ready"})
            async for frame in connection:
                notify_drain = False
                if isinstance(frame, str):
                    control = json.loads(frame)
                    if control not in ({"type": "finish"}, {"type": "finish", "notifyDrain": True}):
                        raise ValueError("Operação desconhecida.")
                    notify_drain = control.get("notifyDrain") is True
                    frame = None
                elif not 0 < len(frame) <= MAX_FRAME_BYTES or len(frame) % 2:
                    raise ValueError("Quadro PCM inválido.")
                work = session.accept(frame)
                if work is None:
                    continue
                try:
                    if pending is not None:
                        await pending
                    pending = asyncio.create_task(publish(work))
                    pending.add_done_callback(lambda _, lease=work.lease: lease.cancel())
                except BaseException:
                    work.lease.cancel()
                    raise
                if work.finish:
                    await pending
                    if notify_drain:
                        await connection.send('{"kind":"draining"}')
                    if refinements is not None:
                        await refinements.drain()
                    await connection.send('{"kind":"done"}')
                    return
        except ConnectionClosed:
            pass
        except Exception as error:
            write_status("nemotron.error", stage="capture", error=type(error).__name__)
            try:
                await connection.send('{"kind":"error"}')
                await connection.close(1011)
            except ConnectionClosed:
                pass
        finally:
            if pending is not None:
                await asyncio.gather(pending, return_exceptions=True)
            if refinements is not None:
                await refinements.close()
            active.discard(connection)

    async with serve(
        handle,
        host="127.0.0.1",
        port=0,
        process_request=authorize,
        compression=None,
        max_size=MAX_FRAME_BYTES,
        max_queue=16,
        close_timeout=2,
    ) as server:
        write_status("nemotron.ready", port=server.sockets[0].getsockname()[1], device=models[0].device.type, dtype="bfloat16" if models[0].device.type == "cuda" else "float32")
        await server.serve_forever()


def stop_at_stdin_end():
    while sys.stdin.buffer.read(1):
        pass
    os._exit(0)


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--asr", required=True, type=Path)
    cli.add_argument("--diar", required=True, type=Path)
    args = cli.parse_args()
    token = os.environ.pop("MEDSUITE_NEMOTRON_TOKEN", "")
    if not token or not args.asr.is_dir() or not args.diar.is_dir():
        write_status("nemotron.error", stage="configuration")
        return 1

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"
    os.environ["WANDB_MODE"] = "disabled"
    stop_on_eof = Thread(target=stop_at_stdin_end, daemon=True)
    os.environ.pop("TORCH_COMPILE_DISABLE", None)
    if os.name != "nt":
        stop_on_eof.start()
    logging.disable(logging.CRITICAL)
    try:
        models = load_models(args.asr, args.diar)
    except Exception as error:
        write_status("nemotron.error", stage="models", error=type(error).__name__)
        return 1
    if os.name == "nt":
        stop_on_eof.start()
    try:
        asyncio.run(run_server(token, models))
    except Exception as error:
        write_status("nemotron.error", stage="server", error=type(error).__name__)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
