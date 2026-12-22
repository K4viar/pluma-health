import argparse
from hmac import compare_digest
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import sys
from threading import BoundedSemaphore, Lock, Thread
import time
import unicodedata


MAX_BODY_BYTES = 2 * 1024 * 1024
MAX_TOKENS = 4096
WINDOW_STRIDE = 256
MAX_TEXTS = 128
# Align server-side per-request deadlines with the caller's AbortSignal
# timeout (120 s CPU / 25 s GPU) so a stalled long document aborts between
# microbatches instead of monopolizing the inference lock after timeout.
CPU_DEADLINE_SECONDS = 120.0
GPU_DEADLINE_SECONDS = 25.0
# Admission is bounded before the body is read or anything is tokenized, so
# concurrent clinicians (at most five) cannot pile up unbounded texts,
# windows and tensors ahead of the serialized inference lock. Refusal fails
# closed: the caller must not fall back to identifiable text.
MAX_CONCURRENT_REQUESTS = 5
ADMISSION_WAIT_SECONDS = 60
# Windows are inferred in microbatches so a long text never materializes
# every 4,096-token window as one padded tensor. Offsets and overlap are
# unchanged; padding only ever extends a microbatch to its longest window.
WINDOW_MICROBATCH = 4


class AdmissionRefused(Exception):
    pass


class InferenceDeadlineExceeded(Exception):
    pass


class AdmissionGate:
    def __init__(self, capacity=MAX_CONCURRENT_REQUESTS):
        self._semaphore = BoundedSemaphore(capacity)

    def acquire(self, timeout=ADMISSION_WAIT_SECONDS):
        if not self._semaphore.acquire(timeout=timeout):
            raise AdmissionRefused()
        return self

    def release(self):
        self._semaphore.release()

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        self.release()
        return False


def pii_thread_limit(environ=None, cpu_count=None):
    """Cap CPU threads so OpenMed does not saturate a clinical laptop."""
    environ = os.environ if environ is None else environ
    configured = environ.get("PLUMA_PII_THREADS", "")
    if configured.isdecimal() and int(configured) > 0:
        return int(configured)
    cores = cpu_count if cpu_count is not None else (os.cpu_count() or 2)
    return max(1, min(4, cores - 1))


def pad_windows(encoded, pad_token_id=0):
    """Pad one microbatch of token windows to its longest window."""
    longest = max((len(ids) for ids in encoded["input_ids"]), default=0)
    padded = {}
    for key, windows in encoded.items():
        fill = pad_token_id if key == "input_ids" else 0
        padded[key] = [list(window) + [fill] * (longest - len(window)) for window in windows]
    return padded


# Bound BLAS/OpenMP and HuggingFace tokenizer pools before torch/transformers load.
for _thread_var in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS"):
    os.environ.setdefault(_thread_var, str(pii_thread_limit()))
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")


def select_window_microbatches(lengths, device="cpu", max_batch=None):
    """Group window indices into microbatches without quadratic padding waste.

    On CPU, a single full window already saturates bounded BLAS threads and
    batching a short tail window against a 4,096-token window nearly doubles
    latency (O(L^2) attention over padding). On GPU, batch up to max_batch
    only when windows are within 2x length of each other.
    """
    limit = WINDOW_MICROBATCH if max_batch is None else max(1, max_batch)
    if device == "cpu" or limit <= 1:
        return [[idx] for idx in range(len(lengths))]
    batches = []
    current = []
    shortest = 0
    longest = 0
    for idx, length in enumerate(lengths):
        if not current:
            current = [idx]
            shortest = longest = length
            continue
        next_short = min(shortest, length)
        next_long = max(longest, length)
        if len(current) >= limit or (next_short > 0 and next_long > next_short * 2):
            batches.append(current)
            current = [idx]
            shortest = longest = length
        else:
            current.append(idx)
            shortest, longest = next_short, next_long
    if current:
        batches.append(current)
    return batches


LABEL_TO_CATEGORY = {
    "FIRSTNAME": "name",
    "MIDDLENAME": "name",
    "LASTNAME": "name",
    "PREFIX": "name",
    "USERNAME": "name",
    "SSN": "document_id",
    "CREDITCARD": "document_id",
    "CREDITCARDISSUER": "document_id",
    "CVV": "document_id",
    "BANKACCOUNT": "document_id",
    "IBAN": "document_id",
    "BIC": "document_id",
    "BITCOINADDRESS": "document_id",
    "ETHEREUMADDRESS": "document_id",
    "LITECOINADDRESS": "document_id",
    "MASKEDNUMBER": "document_id",
    "PIN": "document_id",
    "PASSWORD": "document_id",
    "VIN": "document_id",
    "VRM": "document_id",
    "IMEI": "document_id",
    "DATEOFBIRTH": "birth_date",
    "PHONE": "phone",
    "EMAIL": "email",
    "STREET": "address",
    "BUILDINGNUMBER": "address",
    "SECONDARYADDRESS": "address",
    "CITY": "address",
    "COUNTY": "address",
    "STATE": "address",
    "ZIPCODE": "address",
    "GPSCOORDINATES": "address",
    "ACCOUNTNAME": "record_id",
    "IPADDRESS": "other",
    "MACADDRESS": "other",
    "URL": "other",
    "USERAGENT": "other",
    "ORGANIZATION": "other",
}

REGEX_RULES = (
    ("email", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("document_id", re.compile(r"\b\d{3}\.\d{3}\.\d{3}-\d{2}\b")),
    ("document_id", re.compile(r"\b\d{3}\s\d{4}\s\d{4}\s\d{4}\b")),
    ("phone", re.compile(r"(?:\+?55\s*)?\(?\d{2}\)?\s*9?\d{4}-\d{4}\b")),
    ("record_id", re.compile(r"\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b")),
)

# A documented identity label followed by a multi-token proper name is itself
# identifying evidence. Use it as an offline backstop for missed NER spans.
IDENTITY_LABEL_RE = re.compile(
    r"(?i:\b(?:paciente|acompanhante|responsável|responsavel|mãe|mae|pai|cônjuge|conjuge|nome|contato|chamado|chamada|apelido)\b|\b(?:Dr|Dra)\.)"
    r"(?:[ \t]*(?i:chamad[oa]|de nome|de|é|e))?[ \t]*:?[ \t]*"
    r"(?P<name>[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]+(?:[ \t]+(?:(?:da|de|do|das|dos|e)[ \t]+)?[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]+){1,5})"
    r"(?![\w-])",
    re.UNICODE,
)
RECORD_LABEL_RE = re.compile(
    r"(?i:\b(?:prontuário|prontuario|identificador|matrícula|matricula|registro)\b)"
    r"(?:[ \t]+(?i:fictício|ficticio|do paciente|médico|medico))?[ \t]*:?[ \t]*"
    r"(?P<identifier>(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)+)(?![\w-])"
)


def expand_token_boundaries(text, start, end, category):
    """NER predictions are subword spans, not complete identifiers."""
    if category in ("name", "record_id"):
        def constituent(char):
            return char.isalnum() or char in "-'’" or unicodedata.category(char).startswith("M")
        while start > 0 and constituent(text[start - 1]):
            start -= 1
        while end < len(text) and constituent(text[end]):
            end += 1
    return start, end, category


NAME_BRIDGE_RE = re.compile(r"^(?:[\s.]+|\s+(?:da|de|do|dos|das|e)\s+)$", re.IGNORECASE)
ADDRESS_BRIDGE_RE = re.compile(r"^(?:[\s,/-]+|\s+(?:n[º°]?|apto?\.?|bloco|casa)\s+)$", re.IGNORECASE)
CONTEXT_IDENTIFIER_CATEGORIES = {
    "patientId": "record_id",
    "cpf": "document_id",
    "cns": "document_id",
    "cep": "address",
    "birthDate": "birth_date",
    "address": "address",
    "phone": "phone",
    "email": "email",
}


def strip_accents_with_map(text):
    chars = []
    index_map = []
    for idx, ch in enumerate(text):
        decomposed = unicodedata.normalize("NFD", ch)
        for piece in decomposed:
            if unicodedata.category(piece) == "Mn":
                continue
            chars.append(piece.lower())
            index_map.append(idx)
    return "".join(chars), index_map


def normalize_literal(value):
    return "".join(
        piece.lower()
        for piece in unicodedata.normalize("NFD", value.strip())
        if unicodedata.category(piece) != "Mn"
    )


def find_context_spans(text, context_pii):
    if not context_pii or not text:
        return []
    folded, index_map = strip_accents_with_map(text)
    if not folded:
        return []
    spans = []

    def add_literal(raw_value, category, word_bounded):
        if not isinstance(raw_value, str):
            return
        needle = normalize_literal(raw_value)
        if not needle:
            return
        if word_bounded:
            pattern = re.compile(r"(?<![^\W_])" + r"(?:\s|\\[nrt])+".join(re.escape(part) for part in needle.split()) + r"(?![^\W_])", re.UNICODE)
            for match in pattern.finditer(folded):
                start = index_map[match.start()]
                end = index_map[match.end() - 1] + 1
                spans.append((start, end, category))
        else:
            pos = folded.find(needle)
            while pos != -1:
                start = index_map[pos]
                end = index_map[pos + len(needle) - 1] + 1
                spans.append((start, end, category))
                pos = folded.find(needle, pos + 1)

    for key in ("patientNames", "clinicianNames", "contactNames"):
        values = context_pii.get(key)
        if isinstance(values, list):
            for name in values:
                add_literal(name, "name", True)

    for phone in context_pii.get("additionalPhones", []):
        add_literal(phone, "phone", False)

    identifiers = context_pii.get("patientIdentifiers")
    if isinstance(identifiers, dict):
        for field, category in CONTEXT_IDENTIFIER_CATEGORIES.items():
            value = identifiers.get(field)
            add_literal(value, category, False)
            if isinstance(value, str) and field in ("cpf", "phone"):
                digits = re.sub(r"\D+", "", value)
                if len(digits) >= 8:
                    add_literal(digits, category, False)

    return spans


def merge_spans(text, raw_spans):
    if not raw_spans:
        return []
    ordered = sorted(raw_spans, key=lambda item: (item[0], -(item[1] - item[0])))
    merged = [list(ordered[0])]
    for start, end, category in ordered[1:]:
        prev = merged[-1]
        prev_start, prev_end, prev_cat = prev
        if start <= prev_end:
            if prev_cat == category:
                prev[1] = max(prev_end, end)
            elif end > prev_end:
                merged.append([start, end, category])
            continue
        gap = text[prev_end:start]
        if prev_cat == category and category == "name" and NAME_BRIDGE_RE.match(gap):
            prev[1] = end
            continue
        if prev_cat == category and category == "address" and ADDRESS_BRIDGE_RE.match(gap):
            prev[1] = end
            continue
        merged.append([start, end, category])
    return [(s, e, cat) for s, e, cat in merged if e > s]


def inference_device_and_dtype(torch):
    # Token classification is small enough for CPU; reserve VRAM for generative inference.
    if os.environ.get("PLUMA_PII_DEVICE", "cpu") == "cpu" or not torch.cuda.is_available():
        return "cpu", torch.float32
    return "cuda", torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16


class OpenMedPiiEngine:
    def __init__(self, model_dir):
        import torch
        from transformers import AutoModelForTokenClassification, AutoTokenizer

        self.device, dtype = inference_device_and_dtype(torch)
        self.torch = torch
        torch.set_num_threads(pii_thread_limit())
        try:
            torch.set_num_interop_threads(1)
        except RuntimeError:
            pass
        self.dtype_name = str(dtype).removeprefix("torch.")
        self.tokenizer = AutoTokenizer.from_pretrained(str(model_dir), local_files_only=True)
        self.model = AutoModelForTokenClassification.from_pretrained(
            str(model_dir),
            local_files_only=True,
            dtype=dtype,
        ).to(self.device).eval()
        self.id2label = {int(k): v for k, v in self.model.config.id2label.items()}
        self.lock = Lock()

    def predict_text(self, text, context_pii, deadline=None):
        if not text:
            return []
        if deadline is not None and time.monotonic() >= deadline:
            raise InferenceDeadlineExceeded()
        encoded = self.tokenizer(
            text,
            return_offsets_mapping=True,
            truncation=True,
            max_length=MAX_TOKENS,
            stride=WINDOW_STRIDE,
            return_overflowing_tokens=True,
        )
        offset_windows = encoded.pop("offset_mapping")
        encoded.pop("overflow_to_sample_mapping", None)
        pad_token_id = getattr(self.tokenizer, "pad_token_id", None) or 0
        lengths = [len(ids) for ids in encoded["input_ids"]]
        pred_windows = []
        with self.lock, self.torch.inference_mode():
            for indices in select_window_microbatches(lengths, self.device, WINDOW_MICROBATCH):
                if deadline is not None and time.monotonic() >= deadline:
                    raise InferenceDeadlineExceeded()
                batch = {
                    key: [windows[i] for i in indices]
                    for key, windows in encoded.items()
                }
                inputs = {
                    key: self.torch.tensor(value, dtype=self.torch.long).to(self.device)
                    for key, value in pad_windows(batch, pad_token_id).items()
                }
                logits = self.model(**inputs).logits
                pred_windows.extend(logits.argmax(dim=-1).cpu().tolist())

        raw_spans = []
        for preds, offsets in zip(pred_windows, offset_windows):
            current = None
            for pred_id, (start, end) in zip(preds, offsets):
                if start == end:
                    continue
                label = self.id2label.get(pred_id, "O")
                if label == "O" or "-" not in label:
                    if current is not None:
                        raw_spans.append(current)
                        current = None
                    continue
                prefix, entity_type = label.split("-", 1)
                category = LABEL_TO_CATEGORY.get(entity_type)
                if category is None:
                    if current is not None:
                        raw_spans.append(current)
                        current = None
                    continue
                if prefix == "B" or current is None or current[2] != category or start > current[1] + 1:
                    if current is not None:
                        raw_spans.append(current)
                    current = [start, end, category]
                else:
                    current[1] = max(current[1], end)
            if current is not None:
                raw_spans.append(current)

        merged_ner = merge_spans(text, [expand_token_boundaries(text, s, e, c) for s, e, c in raw_spans])
        regex_spans = []
        for category, pattern in REGEX_RULES:
            for match in pattern.finditer(text):
                regex_spans.append((match.start(), match.end(), category))
        context_spans = find_context_spans(text, context_pii)
        labeled_names = [(m.start("name"), m.end("name"), "name") for m in IDENTITY_LABEL_RE.finditer(text)]
        labeled_records = [(m.start("identifier"), m.end("identifier"), "record_id") for m in RECORD_LABEL_RE.finditer(text)]

        seen = set()
        entities = []
        for start, end, category in context_spans + regex_spans + labeled_names + labeled_records + merged_ner:
            snippet = text[start:end].strip()
            if not snippet or not any(char.isalnum() for char in snippet):
                continue
            key = (snippet, category)
            if key in seen:
                continue
            seen.add(key)
            entities.append({"text": snippet, "category": category})
        return entities


def write_status(event, **fields):
    print(json.dumps({"type": event, **fields}), flush=True)


def run_server(engine, token):
    admission = AdmissionGate()

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def log_message(self, format, *args):
            return

        def send_json(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def authorized(self):
            header = self.headers.get("Authorization", "")
            return compare_digest(header.encode("utf-8"), f"Bearer {token}".encode("utf-8"))

        def do_GET(self):
            if self.path != "/health":
                self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
                return
            if not self.authorized():
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
                return
            self.send_json(HTTPStatus.OK, {"ok": True, "device": engine.device, "dtype": engine.dtype_name})

        def do_POST(self):
            if self.path != "/v1/deidentify":
                self.send_json(HTTPStatus.NOT_FOUND, {"error": "not_found"})
                return
            if not self.authorized():
                self.send_json(HTTPStatus.UNAUTHORIZED, {"error": "unauthorized"})
                return
            try:
                gate = admission.acquire()
            except AdmissionRefused:
                self.close_connection = True
                self.send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "busy"})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > MAX_BODY_BYTES:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_length"})
                    return
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
                texts = payload.get("texts")
                context_pii = payload.get("contextPii") or {}
                if (
                    not isinstance(texts, list)
                    or len(texts) > MAX_TEXTS
                    or not all(isinstance(item, str) for item in texts)
                ):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "invalid_texts"})
                    return
                deadline = time.monotonic() + (
                    CPU_DEADLINE_SECONDS if engine.device == "cpu" else GPU_DEADLINE_SECONDS
                )
                combined = []
                seen = set()
                for item in texts:
                    for entity in engine.predict_text(item, context_pii, deadline=deadline):
                        key = (entity["text"], entity["category"])
                        if key in seen:
                            continue
                        seen.add(key)
                        combined.append(entity)
                self.send_json(HTTPStatus.OK, {"entities": combined})
            except InferenceDeadlineExceeded:
                self.send_json(HTTPStatus.GATEWAY_TIMEOUT, {"error": "inference_timeout"})
            except Exception:
                # Never echo exception text: it could carry clinical content.
                self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "inference_failed"})
            finally:
                gate.release()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True

    def watch_stdin():
        try:
            sys.stdin.buffer.read()
        finally:
            server.shutdown()

    Thread(target=watch_stdin, daemon=True).start()
    write_status("openmed_pii.ready", port=server.server_address[1], device=engine.device, dtype=engine.dtype_name)
    try:
        server.serve_forever()
    finally:
        server.server_close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        engine = OpenMedPiiEngine(args.model)
        entities = engine.predict_text("A paciente fictícia Maria Silva usa o e-mail exemplo@example.com.", {})
        if not any(item["category"] == "name" and "Maria" in item["text"] for item in entities):
            raise RuntimeError("OpenMed PII não identificou o nome fictício.")
        if not any(item["category"] == "email" and item["text"] == "exemplo@example.com" for item in entities):
            raise RuntimeError("OpenMed PII não identificou o e-mail fictício.")
        print(f"{engine.device.upper()} {engine.dtype_name}", flush=True)
        return
    token = os.environ.get("PLUMA_LOCAL_AI_TOKEN")
    if not token:
        raise RuntimeError("Token do sidecar OpenMed PII ausente.")
    engine = OpenMedPiiEngine(args.model)
    run_server(engine, token)


if __name__ == "__main__":
    main()
