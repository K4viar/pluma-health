"""Experimental launcher for a separate, offline Strata diagnostic instance.

No installed source is edited. A matching requested shared-prefix boundary is
an affinity candidate, not evidence that the backend has a usable checkpoint.
Strata still validates the actual token sequence before reusing KV state.
"""
import argparse
import os
import sys
import threading
from pathlib import Path


def install_candidate_router(engine_class):
    original_prefix = engine_class._slot_prefix
    original_generate = engine_class.generate_batched
    local = threading.local()

    def generate(engine, ids, max_new, sampling, cancel, embeddings=None):
        previous = getattr(local, "pin", 0)
        spec = (sampling or {}).get("strata_prefix")
        pin = spec.get("tokens", 0) if isinstance(spec, dict) else 0
        local.pin = pin if (
            not embeddings and type(pin) is int and pin >= 512 and
            str((getattr(engine, "info", None) or {}).get("shared_prefix")) == "1"
        ) else 0
        try:
            yield from original_generate(engine, ids, max_new, sampling, cancel, embeddings)
        finally:
            local.pin = previous

    def prefix(engine, slot, prompt, agreed):
        score = original_prefix(engine, slot, prompt, agreed)
        pin = getattr(local, "pin", 0)
        if (
            not getattr(engine, "inkling_engine", False) or
            not pin or score >= pin or not engine.slot_held[slot]
        ):
            return score
        # Check the precise token prefix against the previous prompt, not
        # semantic similarity or patient identifiers. No prompt bytes are logged.
        previous = engine.slot_prompt[slot]
        if pin < len(prompt) and pin <= len(previous) and prompt[:pin] == previous[:pin]:
            return pin
        return score

    engine_class.generate_batched = generate
    engine_class._slot_prefix = prefix


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--control", required=True)
    parser.add_argument("--candidate-router", action="store_true")
    args, rest = parser.parse_known_args()
    if "--offline" not in rest or "--host" not in rest or rest[rest.index("--host") + 1] != "127.0.0.1":
        parser.error("diagnostic launcher requires --offline --host 127.0.0.1")
    root = Path(args.control).resolve()
    if not (root / "serve/server.py").is_file():
        parser.error("invalid Strata control directory")
    sys.path.insert(0, str(root))
    from serve import server
    if args.candidate_router:
        install_candidate_router(server.StrataEngine)
    os.chdir(root)
    return server.main(rest)


if __name__ == "__main__":
    sys.exit(main())
