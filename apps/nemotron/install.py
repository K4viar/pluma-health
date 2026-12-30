"""Legacy/manual development installer for Nemotron ASR/diarization.

Production installs go through the managed local-resources catalog
(packages/server-runtime/src/services/local-resources), which downloads,
verifies and tests each resource. This script is not shipped in the
installer and its pinned versions may diverge from the portable project;
keep it only for manual development setups.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest
import os
from pathlib import Path
from shutil import which
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import urlopen


SPEECH_REVISION = "4bf07836dfaa2138d55b05f3fdd3692872885e7d"
CHECKPOINTS = (
    (
        "nvidia/nemotron-3.5-asr-streaming-0.6b",
        "ea30d66debe3740a08b573244286791d423d6b3e",
        "nemotron-3.5-asr-streaming-0.6b.nemo",
        "210214ed94039bf6bfbb9a047c7fa289628db75b103e2bf6381fa78285436a74",
    ),
    (
        "nvidia/Nemotron-3-Diarization",
        "52a432672732425e4c19765b9fec9b5810e6f4ba",
        "Nemotron-3-Diarization.nemo",
        "867c53f552998f772e5b5e5c082962ae85ee7ca5669c2bc17d7f615133d4e96d",
    ),
)


def run(*args, **kwargs):
    subprocess.run(args, check=True, **kwargs)


def matches(path, sha256):
    if not path.is_file():
        return False
    with path.open("rb") as artifact:
        return file_digest(artifact, "sha256").hexdigest() == sha256


def fetch_checkpoint(models, checkpoint):
    repo, revision, filename, sha256 = checkpoint
    target = models / Path(filename).stem
    if target.is_dir():
        return
    url = f"https://huggingface.co/{repo}/resolve/{revision}/{filename}"
    with TemporaryDirectory(dir=models) as folder:
        artifact = models / filename
        if not matches(artifact, sha256):
            artifact = Path(folder) / filename
            with urlopen(url, timeout=60) as response, artifact.open("wb") as output:
                while block := response.read(1024 * 1024):
                    output.write(block)
            if not matches(artifact, sha256):
                raise ValueError(f"Checksum inválido: {filename}")
        extracted = Path(folder) / "model"
        with tarfile.open(artifact, mode="r|*") as archive:
            archive.extractall(extracted, filter="data")
        extracted.replace(target)


def has_cuda_gpu():
    if os.environ.get("CUDA_VISIBLE_DEVICES") in ("", "-1"):
        return False
    smi = which("nvidia-smi")
    if not smi and os.name == "nt":
        candidate = Path(os.environ.get("SYSTEMROOT", r"C:\Windows")) / "System32" / "nvidia-smi.exe"
        smi = str(candidate) if candidate.is_file() else None
    if not smi:
        return False
    probe = subprocess.run([smi, "-L"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    return probe.returncode == 0 and "GPU " in probe.stdout


def install_environment(target, force_cpu=False):
    speech = target / f"Speech-{SPEECH_REVISION}"
    if not speech.exists():
        with TemporaryDirectory(dir=target) as folder:
            run("git", "init", "--quiet", folder)
            run("git", "-C", folder, "fetch", "--depth", "1", "https://github.com/NVIDIA-NeMo/Speech.git", SPEECH_REVISION)
            run("git", "-C", folder, "checkout", "--quiet", "--detach", "FETCH_HEAD")
            Path(folder).rename(speech)
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=speech, text=True).strip()
    if revision != SPEECH_REVISION or subprocess.check_output(["git", "status", "--porcelain"], cwd=speech, text=True):
        raise ValueError("A revisão local do NeMo Speech foi modificada.")

    env = {**os.environ, "UV_PROJECT_ENVIRONMENT": str(target / "venv")}
    use_cuda = not force_cpu and has_cuda_gpu()
    windows_overrides = ("--no-install-package", "torch", "--no-install-package", "pyarrow") if os.name == "nt" else ()
    cuda_extra = ("--extra", "cu13") if use_cuda and os.name != "nt" else ()
    run("uv", "sync", "--project", str(speech), "--python", "3.13.16", "--extra", "asr", *cuda_extra,
        "--no-dev", "--locked", "--inexact", *windows_overrides, env=env)
    python = target / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
    if os.name == "nt":
        torch_index = "https://download.pytorch.org/whl/cu132" if use_cuda else "https://download.pytorch.org/whl/cpu"
        torch_spec = "torch==2.12.0+cu132" if use_cuda else "torch==2.12.0+cpu"
        run("uv", "pip", "install", "--python", str(python), "--index", torch_index, torch_spec)
    wheels = ("pyarrow==26.0.1",) if os.name == "nt" else ()
    run("uv", "pip", "install", "--python", str(python), "websockets==16.0", *wheels)
    run(str(python), "-c", "import torch; print('Nemotron: CUDA BF16' if torch.cuda.is_available() and torch.cuda.is_bf16_supported() else 'Nemotron: CPU FP32')")


def acquire_install_lock(file):
    if os.name == "nt":
        import msvcrt

        msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cpu", action="store_true")
    args = parser.parse_args()
    if not which("git"):
        raise RuntimeError("Instale o Git e reabra o terminal para instalar o Nemotron.")
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    folder = "Pluma Health" if os.name == "nt" else "pluma-health"
    target = Path(os.environ.get("PLUMA_NEMOTRON_DIR") or base / folder / "nemotron").resolve()
    models = target / "models"
    target.mkdir(mode=0o700, parents=True, exist_ok=True)
    models.mkdir(mode=0o700, exist_ok=True)
    with (target / ".install.lock").open("a+b") as lock:
        acquire_install_lock(lock)
        with ThreadPoolExecutor(max_workers=3) as pool:
            environment = pool.submit(install_environment, target, args.cpu)
            for job in [pool.submit(fetch_checkpoint, models, item) for item in CHECKPOINTS]:
                job.result()
            environment.result()
    print(f"Nemotron instalado em {target}")


if __name__ == "__main__":
    main()
