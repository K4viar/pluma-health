"""Legacy/manual development installer for d1-2B, OpenMed PII and OCR.

Production installs go through the managed local-resources catalog
(packages/server-runtime/src/services/local-resources), which downloads,
verifies and tests each resource. This script is not shipped in the
installer and its pinned versions may diverge from the portable project;
keep it only for manual development setups.
"""

import argparse
from hashlib import file_digest
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
from platform import machine
from shutil import copyfile, which
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile


D1_FILES = (
    (
        "LiquidAI/d1-2B-GGUF",
        "4a181094d1b6addfaa3a0956f78e7ab2aa406a0c",
        "d1-2B-Q8_0.gguf",
        "073313d92b53b0ac8193db6e906cb3c78a98183d244b15b7b8f5426115c6738c",
    ),
)

OPENMED_PII_FILES = tuple(
    (
        "OpenMed/OpenMed-PII-Portuguese-SnowflakeMed-Large-568M-v1",
        "73e90e3ccb319965a723c76996450ed01ac89f22",
        filename,
        digest,
    )
    for filename, digest in (
        ("config.json", "fa9a86cef445aaa4378e43927950fcae65008c2c17c5a2c41ba0000617a408ab"),
        ("tokenizer.json", "8373f9cd3d27591e1924426bcc1c8799bc5a9affc4fc857982c5d66668dd1f41"),
        ("tokenizer_config.json", "4851e2f810259f1370c0abd7a4a775a24b9acb88eb93b910180a5a0eb63c5c12"),
        ("model.safetensors", "b665ccc1dfa31727d90d783e5609f767be687e7360b08ff601c9d86d73f686d7"),
    )
)

WINDOWS_LLAMA_RELEASE = "b12760"
WINDOWS_LLAMA_ARCHIVE = f"llama-{WINDOWS_LLAMA_RELEASE}-bin-win-cpu-x64.zip"
WINDOWS_LLAMA_SHA256 = "c82a83190be4f0506778d458db685b6ba5d1b06372b7f7083e6e76605c84cb97"


def matches(path, sha256):
    if not path.is_file():
        return False
    with path.open("rb") as reader:
        return file_digest(reader, "sha256").hexdigest() == sha256


def fetch_file(directory, item):
    repo, revision, filename, sha256 = item
    fetch_url(directory, f"https://huggingface.co/{repo}/resolve/{revision}/{filename}", filename, sha256)


def fetch_url(directory, url, filename, sha256):
    target = directory / filename
    if matches(target, sha256):
        return
    with TemporaryDirectory(dir=directory) as folder:
        part = Path(folder) / filename
        with urlopen(url, timeout=120) as response, part.open("wb") as output:
            while block := response.read(4 * 1024 * 1024):
                output.write(block)
        if not matches(part, sha256):
            raise ValueError(f"Falha na verificação do modelo: {filename}")
        part.replace(target)


def install_d1(target):
    model = target / "models" / "d1-2b"
    model.mkdir(mode=0o700, parents=True, exist_ok=True)
    for item in D1_FILES:
        fetch_file(model, item)
    if sys.platform != "win32" or machine() != "AMD64":
        return
    runtime = target / "llama.cpp"
    if all((runtime / name).is_file() for name in (
        "llama-server.exe", "llama-server-impl.dll", "llama.dll", "llama-common.dll",
        "ggml-base.dll", "ggml.dll", "libomp.dll", "mtmd.dll",
    )):
        return
    url = f"https://github.com/ggml-org/llama.cpp/releases/download/{WINDOWS_LLAMA_RELEASE}/{WINDOWS_LLAMA_ARCHIVE}"
    with TemporaryDirectory(dir=target) as folder:
        staging = Path(folder)
        fetch_url(staging, url, WINDOWS_LLAMA_ARCHIVE, WINDOWS_LLAMA_SHA256)
        unpacked = staging / runtime.name
        with ZipFile(staging / WINDOWS_LLAMA_ARCHIVE) as archive:
            archive.extractall(unpacked)
        if runtime.is_dir():
            for file in unpacked.iterdir():
                file.replace(runtime / file.name)
        else:
            unpacked.replace(runtime)


def python_in_venv(venv_dir):
    return venv_dir / ("Scripts/python.exe" if os.name == "nt" else "bin/python")


def has_transformers(python_path):
    if not python_path.is_file():
        return False
    probe = subprocess.run(
        [
            str(python_path),
            "-c",
            "import torch, transformers, safetensors; torch.empty(1, device='cpu')",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return probe.returncode == 0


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


def ensure_venv(target, force_cpu=False):
    venv_dir = target / "venv"
    python = python_in_venv(venv_dir)
    if has_transformers(python):
        return
    if not python.is_file():
        subprocess.run(["uv", "venv", str(venv_dir), "--python", "3.13.16"], check=True)
    use_cuda = not force_cpu and has_cuda_gpu()
    torch_index = "https://download.pytorch.org/whl/cu132" if use_cuda else "https://download.pytorch.org/whl/cpu"
    torch_spec = "torch==2.12.0+cu132" if use_cuda else "torch==2.12.0+cpu"
    subprocess.run(
        ["uv", "pip", "install", "--python", str(python), "--index", torch_index, torch_spec],
        check=True,
    )
    subprocess.run(
        [
            "uv",
            "pip",
            "install",
            "--python",
            str(python),
            "transformers",
            "safetensors",
            "tokenizers",
        ],
        check=True,
    )
    if not has_transformers(python):
        raise RuntimeError("Não foi possível preparar o PyTorch e Transformers para OpenMed PII.")


def install_ocr(target):
    source = Path(__file__).resolve().parent
    venv = target / "ocr-venv"
    model = target / "models" / "ocr-por"
    model.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not python_in_venv(venv).is_file():
        subprocess.run(["uv", "venv", str(venv), "--python", "3.13.16"], check=True)
    subprocess.run(
        ["uv", "pip", "install", "--python", str(python_in_venv(venv)), "--only-binary", ":all:",
         "--require-hashes", "--requirements", str(source / "ocr-requirements.txt")],
        check=True,
    )
    filename = "por.traineddata"
    digest = "c4932b937207a9514b7514d518b931a99938c02a28a5a5a553f8599ed58b7deb"

    with TemporaryDirectory(dir=target) as folder:
        staging = Path(folder)
        if not matches(model / filename, digest):
            url = f"https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/{filename}"
            with urlopen(url, timeout=30) as response, (staging / filename).open("wb") as output:
                output.write(response.read(4 * 1024 * 1024))
            if not matches(staging / filename, digest):
                raise RuntimeError("Falha na verificação do modelo de OCR.")
            (staging / filename).replace(model / filename)
        sidecar = staging / "ocr_sidecar.py"
        copyfile(source / sidecar.name, sidecar)
        sidecar.replace(target / sidecar.name)


def main():
    parser = argparse.ArgumentParser()
    resources = parser.add_mutually_exclusive_group()
    resources.add_argument("--ocr-only", action="store_true")
    resources.add_argument("--d1-only", action="store_true")
    parser.add_argument("--cpu", action="store_true")
    args = parser.parse_args()
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
    else:
        base = Path(os.environ.get("XDG_DATA_HOME") or Path.home() / ".local" / "share")
    folder = "Pluma Health" if os.name == "nt" else "pluma-health"
    target = Path(os.environ.get("PLUMA_LOCAL_AI_DIR") or base / folder / "local-ai").resolve()
    pii_dir = target / "models" / "openmed-pii-pt"
    target.mkdir(mode=0o700, parents=True, exist_ok=True)
    if args.d1_only:
        install_d1(target)
        print(f"Arquivos do Liquid d1-2B instalados em {target}")
        return
    install_ocr(target)
    if args.ocr_only:
        print(f"OCR local instalado em {target}")
        return
    pii_dir.mkdir(mode=0o700, parents=True, exist_ok=True)

    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = [pool.submit(install_d1, target)]
        jobs.extend(pool.submit(fetch_file, pii_dir, item) for item in OPENMED_PII_FILES)
        jobs.append(pool.submit(ensure_venv, target, args.cpu))
        for job in jobs:
            job.result()

    with TemporaryDirectory(dir=target) as folder:
        sidecar = Path(folder) / "pii_sidecar.py"
        copyfile(Path(__file__).with_name("pii_sidecar.py"), sidecar)
        sidecar.replace(target / "pii_sidecar.py")
    print(f"Modelos locais de IA instalados em {target}")


if __name__ == "__main__":
    main()
