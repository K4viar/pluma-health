import argparse
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, HTTPServer
from io import BytesIO
import json
import math
import os
from pathlib import Path
import signal
from select import select
import socket
import subprocess
import sys
from threading import Event, Lock, Thread
from time import monotonic
import warnings


MAX_BYTES = 10 * 1024 * 1024
MAX_PAGES = 10
MAX_PIXELS = 16_000_000
MAX_MEMORY = 512 * 1024 * 1024
PAGE_TIMEOUT = 12
FORMATS = {"image/png": "PNG", "image/jpeg": "JPEG", "image/webp": "WEBP"}
ALLOWED_MEDIA_TYPES = {
    "application/pdf": "application/pdf",
    "image/png": "image/png",
    "image/jpeg": "image/jpeg",
    "image/webp": "image/webp",
}


def limit_worker_memory():
    if os.name != "nt":
        import resource

        limit = resource.getrlimit(resource.RLIMIT_AS)[1]
        ceiling = MAX_MEMORY if limit < 0 else min(MAX_MEMORY, limit)
        resource.setrlimit(resource.RLIMIT_AS, (ceiling, limit))
        if hasattr(resource, "RLIMIT_CORE"):
            resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        return

    import ctypes as c
    from ctypes import wintypes as w

    class BasicLimit(c.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", c.c_longlong), ("PerJobUserTimeLimit", c.c_longlong),
            ("LimitFlags", w.DWORD), ("MinimumWorkingSetSize", c.c_size_t),
            ("MaximumWorkingSetSize", c.c_size_t), ("ActiveProcessLimit", w.DWORD),
            ("Affinity", c.c_size_t), ("PriorityClass", w.DWORD), ("SchedulingClass", w.DWORD),
        ]

    class ExtendedLimit(c.Structure):
        _fields_ = [
            ("BasicLimitInformation", BasicLimit), ("IoInfo", c.c_ulonglong * 6),
            ("ProcessMemoryLimit", c.c_size_t), ("JobMemoryLimit", c.c_size_t),
            ("PeakProcessMemoryUsed", c.c_size_t), ("PeakJobMemoryUsed", c.c_size_t),
        ]

    kernel = c.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [w.LPVOID, w.LPCWSTR]
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, w.LPVOID, w.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    settings = ExtendedLimit()
    settings.BasicLimitInformation.LimitFlags = 0x100
    settings.ProcessMemoryLimit = MAX_MEMORY
    if not job or not kernel.SetInformationJobObject(job, 9, c.byref(settings), c.sizeof(settings)):
        raise OSError("Memory limit unavailable")
    if not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        raise OSError("Memory limit unavailable")


def check_dimensions(width, height):
    if not 0 < width <= 8192 or not 0 < height <= 8192 or width * height > MAX_PIXELS:
        raise ValueError("Image dimensions")


def worker(model, media_type, index):
    limit_worker_memory()
    os.environ["OMP_THREAD_LIMIT"] = "1"
    from PIL import Image, ImageOps
    from tesserocr import PyTessBaseAPI, PSM

    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    warnings.simplefilter("error", Image.DecompressionBombWarning)
    contents = sys.stdin.buffer.read(MAX_BYTES + 1)
    if not 0 < len(contents) <= MAX_BYTES:
        raise ValueError("Source length")

    with PyTessBaseAPI(path=model, lang="por", psm=PSM.AUTO) as engine:
        if media_type == "application/pdf":
            import pypdfium2 as pdfium

            if not contents.startswith(b"%PDF-"):
                raise ValueError("PDF signature")
            with pdfium.PdfDocument(contents) as pdf:
                if not pdfium.raw.FPDF_GetDocPermissions(pdf.raw) & 0x10:
                    raise ValueError("PDF copy permission")
                count = len(pdf)
                if not 1 <= count <= MAX_PAGES:
                    raise ValueError("Page count")
                page = pdf[index]
                try:
                    width, height = page.get_size()
                    scale = 250 / 72
                    check_dimensions(math.ceil(width * scale), math.ceil(height * scale))
                    bitmap = page.render(scale=scale)
                    try:
                        engine.SetImage(bitmap.to_pil().convert("L"))
                    finally:
                        bitmap.close()
                finally:
                    page.close()
        else:
            count = 1
            with Image.open(BytesIO(contents), formats=[FORMATS[media_type]]) as image:
                check_dimensions(*image.size)
                if getattr(image, "n_frames", 1) != 1:
                    raise ValueError("Multiple image frames")
                engine.SetImage(ImageOps.exif_transpose(image).convert("L"))
        text = engine.GetUTF8Text()
    return {"count": count, **page_text(text)}


def page_text(text):
    lines = text.splitlines()
    if len(text.encode("utf-16-le")) > 64_000 or sum(bool(line.strip()) for line in lines) > 500:
        raise ValueError("Text limit")
    return {
        "text": text,
        "blocks": [line for line in lines if line.strip() and len(line.encode("utf-16-le")) <= 2000],
    }


def run_server(model, token):
    current = None
    closing = Event()
    lock = Lock()

    def run_child(args, data, connection, deadline):
        nonlocal current
        if monotonic() >= deadline:
            raise ValueError("Page timeout")
        with lock:
            if closing.is_set():
                raise OSError("Sidecar closing")
            current = child = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                               stderr=subprocess.DEVNULL, close_fds=True)
        finished = Event()

        def interrupt_worker():
            while not finished.wait(0.25):
                try:
                    disconnected = connection_closed(connection)
                except OSError:
                    disconnected = True
                if monotonic() >= deadline or disconnected:
                    with lock:
                        if child.poll() is None:
                            child.kill()
                    return

        watchdog = Thread(target=interrupt_worker, daemon=True)
        watchdog.start()
        try:
            encoded, _ = child.communicate(data)
            if child.returncode != 0:
                raise ValueError("OCR worker failed")
        finally:
            finished.set()
            watchdog.join()
            with lock:
                if child.poll() is None:
                    child.kill()
                child.wait()
                current = None
            child.stdin.close()
            child.stdout.close()
        return json.loads(encoded)

    def extract(contents, media_type, connection):
        pages, count = [], 1
        while len(pages) < count:
            deadline = monotonic() + PAGE_TIMEOUT
            args = [sys.executable, "-I", "-u", __file__, "--model", model, "--page", str(len(pages)),
                    "--media-type", media_type]
            page = run_child(args, contents, connection, deadline)
            count = page.pop("count")
            pages.append({"page": len(pages) + 1, **page})
        return {"pages": pages}

    def connection_closed(connection):
        ready, _, _ = select([connection], [], [], 0)
        return ready and not connection.recv(1, socket.MSG_PEEK)

    class Handler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(5)

        def log_message(self, *_args):
            pass

        def do_POST(self):
            if self.path != "/v1/ocr":
                self.send_error(404)
                return
            if not compare_digest(self.headers.get("Authorization", "").encode(), b"Bearer " + token):
                self.send_error(401)
                return
            media_type = ALLOWED_MEDIA_TYPES.get(self.headers.get("Content-Type"))
            if media_type is None:
                self.send_error(415)
                return
            lengths = self.headers.get_all("Content-Length", [])
            if len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdecimal() or len(lengths[0]) > 8 or self.headers.get("Transfer-Encoding"):
                self.send_error(400)
                return
            length = int(lengths[0])
            if not 0 < length <= MAX_BYTES:
                self.send_error(413)
                return
            try:
                contents = self.rfile.read(length)
                if len(contents) != length:
                    raise ValueError("Source length")
                response = json.dumps(extract(contents, media_type, self.connection), ensure_ascii=False).encode()
            except (OSError, ValueError, subprocess.SubprocessError):
                self.send_error(422)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(response)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(response)

    def close_on_eof():
        sys.stdin.buffer.read(1)
        closing.set()
        with lock:
            if current and current.poll() is None:
                current.kill()

    def stop(*_args):
        raise SystemExit(0)

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        signal.signal(signal.SIGTERM, stop)
        Thread(target=close_on_eof, daemon=True).start()
        server.timeout = 0.25
        print(json.dumps({"type": "ocr.ready", "port": server.server_port}), flush=True)
        try:
            while not closing.is_set():
                server.handle_request()
        finally:
            if current and current.poll() is None:
                current.kill()
                current.wait()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--page", type=int)
    parser.add_argument("--media-type")
    args = parser.parse_args()
    model = str(Path(args.model).resolve())
    if args.page is not None:
        print(json.dumps(worker(model, args.media_type, args.page)))
        return
    token = os.environ.pop("PLUMA_LOCAL_AI_TOKEN", "")
    if len(token) < 32 or not (Path(model) / "por.traineddata").is_file():
        raise SystemExit(1)
    run_server(model, token.encode())


if __name__ == "__main__":
    main()
