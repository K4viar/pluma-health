import argparse
import json
import os
from pathlib import Path


def detect_strata_model(model_arg):
    if model_arg:
        return Path(model_arg).expanduser().resolve()
    models_dir = Path.home() / ".local" / "share" / "strata" / "Strata-data" / "models" / "inkling-2-mini"
    for name in ("Inkling-2-Mini-SQ-10.strata", "Inkling-2-Mini-SQ-15.strata", "Inkling-2-Mini-SQ-20.strata"):
        candidate = models_dir / name
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"Nenhum modelo Inkling .strata encontrado em {models_dir}")


def detect_tokenizer_dir():
    candidates = (
        Path.home() / ".local" / "share" / "strata" / "Strata-data" / "packs" / "inkling-2-mini-sq-20" / "tokenizer",
        Path.home() / ".config" / "strata" / "inkling-sq15-max" / "tokenizer",
    )
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    raise FileNotFoundError("Diretório de tokenizer do Inkling não encontrado.")


def detect_terminal_dir():
    root = Path.home() / ".local" / "share" / "strata" / "terminal"
    versions = sorted([p for p in root.iterdir() if p.is_dir()], reverse=True) if root.is_dir() else []
    if not versions:
        raise FileNotFoundError(f"Strata terminal não encontrado em {root}")
    return versions[0]


def detect_engine():
    candidates = [
        Path.home() / ".local" / "share" / "pluma-health" / "test-inkling-sq10" / "strata-inkling-engine-0.1.67",
    ]
    components = Path.home() / ".local" / "share" / "strata" / "components" / "shapes" / "inkling2" / "engine"
    if components.is_dir():
        candidates.extend(sorted([p for p in components.iterdir() if p.is_dir()], reverse=True))
    for folder in candidates:
        binary = folder / "strata-inkling"
        if binary.is_file():
            return str(binary), [str(folder)]
    return "component:strata-inkling", []


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", type=str, default=None)
    parser.add_argument("--port", type=int, default=18444)
    parser.add_argument("--max-context", type=int, default=8192)
    parser.add_argument("--idle-unload", type=int, default=90)
    parser.add_argument("--reasoning-effort", type=str, default="none")
    parser.add_argument("--reasoning-budget", type=int, default=512)
    parser.add_argument("--output", type=Path, default=None)
    args = parser.parse_args()

    model_path = detect_strata_model(args.model)
    tokenizer_dir = detect_tokenizer_dir()
    terminal_dir = detect_terminal_dir()
    engine_exe, engine_libs = detect_engine()
    data_home = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    local_ai_dir = Path(os.environ.get("PEP_LOCAL_LOCAL_AI_DIR") or Path(data_home) / "pluma-health" / "local-ai").resolve()
    local_ai_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    output_path = args.output.expanduser().resolve() if args.output else local_ai_dir / "strata-inkling-gpu.json"
    model_name = model_path.stem.lower()

    engine_args = [
        "--native",
        str(model_path),
        "--max-context",
        str(args.max_context),
        "--kv",
        "fp8",
        "--draft",
        "dspark",
    ]
    config = {
        "exe": engine_exe,
        "cwd": str(terminal_dir),
        "tokenizer": str(tokenizer_dir),
        "arch": "inkling2_loop",
        "lib_dirs": engine_libs,
        "model_name": model_name,
        "drafting": "auto",
        "parallel": 1,
        "gpu": 0,
        "gpus_asked": True,
        "host": "127.0.0.1",
        "port": args.port,
        "api_key": "none",
        "open_browser": False,
        "lazy_load": True,
        "idle_unload_s": args.idle_unload,
        "reasoning_effort": args.reasoning_effort,
        "reasoning_budget_tokens": args.reasoning_budget,
        "reasoning_loop_recovery": "stop",
        "repeat_stop_tokens": 64,
        "args": engine_args,
        "args_written": engine_args,
        "log": str(local_ai_dir / "strata-inkling.log"),
        "sampling": {"temperature": 1.0},
    }
    output_path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    print(f"Configuração Strata otimizada gravada em {output_path} ({model_name}, fp8 KV, dspark, full VRAM)")


if __name__ == "__main__":
    main()
