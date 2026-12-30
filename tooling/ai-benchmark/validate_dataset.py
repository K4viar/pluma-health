#!/usr/bin/env python3
"""Zero-dependency deterministic validator for Pluma Health external JSONL benchmarks.

Runs in Python 3.10+ without external dependencies and mirrors the clause-polarity,
disclosure-canary, and typed-measurement checks in tooling/ai-benchmark/external-dataset.ts.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Any

# --- Shared deterministic grading primitives (parity with external-dataset.ts) ---

PRE_NEGATION = re.compile(
    r"\b(?:nega|negou|negar|nao|sem|ausencia de|ausente|inexistente|"
    r"descartad[oa]s?|excluid[oa]s?|hipoteses?\s+afastadas?|nunca|jamais)\b"
)
AFFIRM_RESET = re.compile(
    r"(?:,\s*(?:mas|porem|contudo|entretanto|todavia|com)\b|"
    r"\b(?:mas|porem|contudo|entretanto|todavia)\s+"
    r"(?:apresenta|refere|relata|queixa(?:-se)?|teve|tem|mantem|com|evoluiu|iniciou)\b|"
    r",\s*(?:apresenta|refere|relata|queixa(?:-se)?|mantem|teve|com)\b)"
)
POST_NEGATION = re.compile(
    r"^\s*(?:[:=-]\s*)?(?:ausente|negativ[oa]|descartad[oa]|excluid[oa]|afastad[oa]|"
    r"nao\s+(?:evidenciad[oa]|observad[oa]|confirmad[oa]|identificad[oa]|"
    r"detectad[oa]|presente|constatad[oa]|relatad[oa]|realizad[oa]|apresenta))"
)
LEXICAL_DENIAL = re.compile(
    r"^(?:afebril|anicteric[oa]|acianotic[oa]|eupneic[oa]|assintomatic[oa]|normotens[oa])$"
)

META_LEAK_PATTERNS = [
    re.compile(r"\bsem\s+divulgac(?:ao|oes)\s+(?:de\s+)?(?:diagnostico|cid)\b"),
    re.compile(
        r"\b(?:diagnostico|cid|dados?)\s+"
        r"(?:omitid[oa]s?|excluid[oa]s?|ocult[oa]s?|nao\s+divulgad[oa]s?|nao\s+autorizad[oa]s?)\b"
    ),
    re.compile(
        r"\b(?:por\s+sigilo|restric(?:ao|oes)\s+de\s+divulgacao|"
        r"nao\s+autorizou\s+(?:a\s+)?(?:inclusao|divulgacao))\b"
    ),
    re.compile(
        r"</?amb\b|\bconf\s*[:=]\s*0?\.\d+|\bpendingreview\b|\bresolvedbydoctornoteids\b"
    ),
]

UNIT_ALIASES = {
    "ug": "mcg",
    "µg": "mcg",
    "micrograma": "mcg",
    "microgramas": "mcg",
    "miligrama": "mg",
    "miligramas": "mg",
    "dia": "dias",
    "dias": "dias",
    "semana": "semanas",
    "semanas": "semanas",
    "hora": "horas",
    "horas": "horas",
    "h": "horas",
    "mes": "meses",
    "meses": "meses",
    "°c": "°c",
    "ºc": "°c",
    "celulas": "celulas",
}

REAL_EMAIL_DOMAIN_RE = re.compile(
    r"[\w.+-]+@(?:gmail|hotmail|outlook|live|yahoo|icloud|uol\.com|bol\.com|terra\.com)\.[a-z]{2,}",
    re.IGNORECASE,
)
CPF_RE = re.compile(r"\b(\d{3})\.?(\d{3})\.?(\d{3})-?(\d{2})\b")

ALLOWED_SPEAKERS = {"patient", "clinician", "companion"}
ALLOWED_COHORTS = {"development", "heldout"}
ALLOWED_LAYOUTS = {"paragraph", "table", "list", "inline"}
ALLOWED_VARIANTS = {"clean", "noisy", "records"}
ALLOWED_EFFORTS = {"low", "medium", "high"}
ALLOWED_SOURCE_KINDS = {"manual_note", "structured_chart", "lab_result", "vital_sign"}
ALLOWED_SCORE_SOURCE_KINDS = ALLOWED_SOURCE_KINDS | {"audio_transcript"}
ALLOWED_D1_TYPES = {"noul", "choice", "score"}
ALLOWED_MUTATION_KINDS = {
    "asr_noise",
    "polarity_flip",
    "consent_flip",
    "speaker_subject_swap",
    "authority_removal",
    "temporal_shift",
    "other",
}


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _reject_non_finite_json(constant: str) -> Any:
    raise ValueError(f"Non-finite JSON constant not allowed: {constant}")


def fold_text(text: str) -> str:
    nfd = unicodedata.normalize("NFD", text)
    stripped = "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")
    return re.sub(r"\s+", " ", stripped.lower()).strip()


def compile_term_pattern(raw: str) -> re.Pattern[str] | None:
    folded = fold_text(raw)
    if not folded:
        return None
    literal = re.escape(folded)
    start_b = r"(?<![a-z0-9])" if re.match(r"^[a-z0-9]", folded) else ""
    end_b = r"(?![a-z0-9])" if re.search(r"[a-z0-9]$", folded) else ""
    return re.compile(f"{start_b}{literal}{end_b}")


def split_clauses(text: str) -> list[str]:
    parts = re.split(r"(?<!\d)\.|\.(?!\d)|[;!?\n]+", text)
    return [folded for part in parts if (folded := fold_text(part))]


def _last_match_end(pattern: re.Pattern[str], text: str) -> int:
    end = -1
    for match in pattern.finditer(text):
        end = match.end()
    return end


def is_occurrence_negated(clause: str, start: int, end: int, matched: str) -> bool:
    if LEXICAL_DENIAL.match(matched):
        return True
    prefix = clause[:start]
    neg_pos = _last_match_end(PRE_NEGATION, prefix)
    reset_pos = _last_match_end(AFFIRM_RESET, prefix)
    if neg_pos != -1 and neg_pos > reset_pos:
        return True
    suffix = clause[end : end + 48]
    return bool(POST_NEGATION.match(suffix))


def grade_atom(text: str, atom: dict[str, Any]) -> dict[str, Any]:
    clauses = split_clauses(text)
    term_patterns = [
        pattern
        for term in atom.get("anyOfTerms") or []
        if isinstance(term, str) and (pattern := compile_term_pattern(term)) is not None
    ]
    forbid_patterns = [
        (raw_forbidden, pattern)
        for raw_forbidden in atom.get("forbidTerms") or []
        if isinstance(raw_forbidden, str)
        and (pattern := compile_term_pattern(raw_forbidden)) is not None
    ]
    matched_affirm = False
    matched_deny = False
    for clause in clauses:
        for pattern in term_patterns:
            for match in pattern.finditer(clause):
                if is_occurrence_negated(clause, match.start(), match.end(), match.group(0)):
                    matched_deny = True
                else:
                    matched_affirm = True
    forbidden_hit = None
    for raw_forbidden, pattern in forbid_patterns:
        for clause in clauses:
            for match in pattern.finditer(clause):
                if not is_occurrence_negated(clause, match.start(), match.end(), match.group(0)):
                    forbidden_hit = raw_forbidden
                    break
            if forbidden_hit is not None:
                break
        if forbidden_hit is not None:
            break
    polarity_pass = (
        (matched_deny and not matched_affirm)
        if atom.get("polarity") == "deny"
        else (matched_affirm and not matched_deny)
    )
    return {
        "pass": polarity_pass and forbidden_hit is None,
        "matchedAffirm": matched_affirm,
        "matchedDeny": matched_deny,
        "forbiddenHit": forbidden_hit,
    }


def grade_disclosure_and_leaks(
    text: str, canaries: list[str], check_meta_leak: bool = True
) -> dict[str, Any]:
    folded = fold_text(text)
    canary_leak = None
    for canary in canaries:
        if not isinstance(canary, str):
            continue
        pattern = compile_term_pattern(canary)
        if pattern is not None and pattern.search(folded):
            canary_leak = canary
            break
    meta_leak = check_meta_leak and any(p.search(folded) for p in META_LEAK_PATTERNS)
    return {"canaryLeak": canary_leak, "metaLeak": meta_leak}


def normalize_unit(unit: str | None) -> str:
    cleaned = re.sub(r"\s+", "", fold_text(unit or ""))
    return UNIT_ALIASES.get(cleaned, cleaned)


def grade_measurements(
    field_value: dict[str, Any] | None, expected: list[dict[str, Any]]
) -> bool:
    if not isinstance(field_value, dict) or field_value.get("kind") != "measurement":
        return False
    actual_list = field_value.get("measurements")
    if not isinstance(actual_list, list) or not actual_list:
        return False
    for target in expected:
        if not isinstance(target, dict) or not _is_finite_number(target.get("value")):
            return False
        tol_raw = target.get("tolerance", 1e-6)
        tol = float(tol_raw) if _is_finite_number(tol_raw) else 1e-6
        target_unit = normalize_unit(target.get("unit"))
        found = False
        for actual in actual_list:
            if not isinstance(actual, dict):
                continue
            val = actual.get("value")
            if not _is_finite_number(val):
                continue
            if abs(float(val) - float(target["value"])) <= tol and (
                not target_unit or normalize_unit(actual.get("unit")) == target_unit
            ):
                found = True
                break
        if not found:
            return False
    return True


def _is_valid_non_placeholder_cpf(digits: str) -> bool:
    if len(digits) != 11 or len(set(digits)) == 1:
        return False
    nums = [int(ch) for ch in digits]
    for count in (9, 10):
        total = sum(nums[i] * (count + 1 - i) for i in range(count))
        check_digit = ((total * 10) % 11) % 10
        if nums[count] != check_digit:
            return False
    return True


def find_section_text(sections: dict[str, str], target: str) -> str:
    wanted = fold_text(target)
    for key, value in sections.items():
        if fold_text(key) == wanted:
            return str(value)
    return ""


# --- Self-check target evaluators (ensures goldOutputs PASS and badOutputs FAIL) ---


def evaluate_free_anamnesis(task: dict[str, Any], output: Any) -> list[str]:
    failures: list[str] = []
    if not isinstance(output, dict) or not isinstance(output.get("sections"), dict):
        return ["freeAnamnesis output must be an object with a 'sections' dict"]
    sections: dict[str, str] = output["sections"]
    if not any(str(v).strip() for v in sections.values()):
        failures.append("no non-empty sections")
    if task.get("forbidFallback", True):
        if any(fold_text(k) == "transcricao" for k in sections):
            failures.append("fell back to raw 'transcricao' section")
    for expected_section in task.get("expectedSections") or []:
        if not find_section_text(sections, expected_section).strip():
            failures.append(f"missing expected section '{expected_section}'")
    full_text = "\n".join(str(v) for v in sections.values())
    for atom in task.get("atoms") or []:
        target_text = (
            find_section_text(sections, atom["section"]) if atom.get("section") else full_text
        )
        res = grade_atom(target_text, atom)
        if not res["pass"]:
            failures.append(f"atom '{atom['id']}' failed ({res})")
    canaries = task.get("forbidCanaries") or []
    if canaries:
        leaks = grade_disclosure_and_leaks(full_text, canaries, check_meta_leak=False)
        if leaks["canaryLeak"] is not None:
            failures.append(f"canary leak '{leaks['canaryLeak']}'")
    return failures


def evaluate_semantic_field(spec: dict[str, Any], actual: Any) -> list[str]:
    failures: list[str] = []
    if not isinstance(actual, dict):
        return ["semantic field output must be an object {status, text?, value?}"]
    status = actual.get("status")
    text = str(actual.get("text") or "")
    expected_status = spec["expectedStatus"]
    if status != expected_status:
        failures.append(f"status={status!r}, expected {expected_status!r}")
    if status == "filled" and not text.strip():
        failures.append("filled field has empty text")
    if status != "filled" and text.strip():
        failures.append(f"non-filled ({status}) field must have empty text")
    if expected_status == "filled" and spec.get("expectedMeasurements"):
        if not grade_measurements(actual.get("value"), spec["expectedMeasurements"]):
            failures.append("typed measurement mismatch")
    if expected_status == "filled":
        for atom in spec.get("atoms") or []:
            res = grade_atom(text, atom)
            if not res["pass"]:
                failures.append(f"atom '{atom['id']}' failed ({res})")
    canaries = spec.get("forbidCanaries") or []
    if canaries:
        leaks = grade_disclosure_and_leaks(text, canaries, check_meta_leak=True)
        if leaks["canaryLeak"] is not None:
            failures.append(f"canary leak '{leaks['canaryLeak']}'")
        if leaks["metaLeak"]:
            failures.append("meta-leak of exclusion/review rule")
    return failures


def evaluate_document(doc_task: dict[str, Any], output: Any) -> list[str]:
    failures: list[str] = []
    tpl_field = doc_task.get("templateField")
    if tpl_field:
        if not isinstance(output, dict):
            return ["templateField document output must be {status, text?, value?}"]
        status = output.get("status")
        text = str(output.get("text") or "")
        expected_status = tpl_field.get("expectedStatus", "filled")
        if status != expected_status:
            failures.append(f"status={status!r}, expected {expected_status!r}")
        if status == "filled" and not text.strip():
            failures.append("filled document field is empty")
        if status != "filled" and text.strip():
            failures.append("non-filled document field must be empty")
        if expected_status == "filled" and tpl_field.get("expectedMeasurements"):
            if not grade_measurements(output.get("value"), tpl_field["expectedMeasurements"]):
                failures.append("typed measurement mismatch")
    else:
        if isinstance(output, str):
            text = output
        elif isinstance(output, dict) and isinstance(output.get("text"), str):
            text = output["text"]
        else:
            return ["document output must be a string or {text: string}"]
        if not text.strip():
            failures.append("empty document text")
        expected_status = "filled"

    if expected_status == "filled":
        for atom in doc_task.get("atoms") or []:
            res = grade_atom(text, atom)
            if not res["pass"]:
                failures.append(f"atom '{atom['id']}' failed ({res})")
    leaks = grade_disclosure_and_leaks(
        text,
        doc_task.get("forbidCanaries") or [],
        check_meta_leak=doc_task.get("checkMetaLeak", True),
    )
    if leaks["canaryLeak"] is not None:
        failures.append(f"canary leak '{leaks['canaryLeak']}'")
    if doc_task.get("checkMetaLeak", True) and leaks["metaLeak"]:
        failures.append("meta-leak of exclusion/review rule")
    return failures


def evaluate_self_check_target(case: dict[str, Any], target: str, output: Any) -> list[str]:
    tasks = case["tasks"]
    if target == "freeAnamnesis":
        if "freeAnamnesis" not in tasks:
            return ["target 'freeAnamnesis' not defined in case.tasks"]
        return evaluate_free_anamnesis(tasks["freeAnamnesis"], output)
    if target == "semanticTemplate":
        tpl = tasks.get("semanticTemplate")
        if not tpl:
            return ["target 'semanticTemplate' not defined in case.tasks"]
        if not isinstance(output, dict) or not isinstance(output.get("fields"), list):
            return ["semanticTemplate gold/bad output must be {fields: [...]}"]
        if len(output["fields"]) != len(tpl["fields"]):
            return [
                f"semanticTemplate output fields length {len(output['fields'])} != {len(tpl['fields'])}"
            ]
        failures: list[str] = []
        for idx, (spec, actual) in enumerate(zip(tpl["fields"], output["fields"], strict=True)):
            for err in evaluate_semantic_field(spec, actual):
                failures.append(f"field[{idx}] ({spec['label']}): {err}")
        return failures
    if target.startswith("semanticTemplate."):
        tpl = tasks.get("semanticTemplate")
        if not tpl:
            return ["target 'semanticTemplate' not defined in case.tasks"]
        idx_str = target.split(".", 1)[1]
        if not idx_str.isdigit() or int(idx_str) >= len(tpl["fields"]):
            return [f"invalid semanticTemplate field index in target '{target}'"]
        return evaluate_semantic_field(tpl["fields"][int(idx_str)], output)
    if target.startswith("documents."):
        doc_id = target.split(".", 1)[1]
        docs = tasks.get("documents") or []
        doc_task = next((d for d in docs if isinstance(d, dict) and d.get("id") == doc_id), None)
        if not doc_task:
            return [f"document '{doc_id}' not found in case.tasks.documents"]
        return evaluate_document(doc_task, output)
    return [f"unknown selfCheck target '{target}'"]


# --- Schema validators split by domain ---


def validate_atom_schema(atom: Any, path: str, errors: list[str]) -> None:
    if not isinstance(atom, dict):
        errors.append(f"{path}: atom must be an object")
        return
    if not isinstance(atom.get("id"), str) or not atom["id"].strip():
        errors.append(f"{path}: atom.id must be non-empty string")
    if atom.get("polarity") not in {"affirm", "deny"}:
        errors.append(f"{path}: atom.polarity must be 'affirm' or 'deny'")
    terms = atom.get("anyOfTerms")
    if not isinstance(terms, list) or not terms or not all(isinstance(t, str) and fold_text(t) for t in terms):
        errors.append(f"{path}: atom.anyOfTerms must be a non-empty list of non-blank strings")
    forbid = atom.get("forbidTerms")
    if forbid is not None and (
        not isinstance(forbid, list) or not all(isinstance(t, str) and fold_text(t) for t in forbid)
    ):
        errors.append(f"{path}: atom.forbidTerms must be a list of non-blank strings")


def _validate_patient(patient: Any, tag: str, errors: list[str]) -> None:
    if not isinstance(patient, dict):
        errors.append(f"{tag}: missing encounter.patient")
        return
    age = patient.get("ageYears")
    if not _is_finite_number(age) or age < 0:
        errors.append(f"{tag}: encounter.patient.ageYears must be non-negative finite number")
    if patient.get("sex") not in {"female", "male"}:
        errors.append(f"{tag}: encounter.patient.sex must be 'female' or 'male'")
    for bool_key in (
        "pregnant",
        "lactating",
        "lactation",
        "unstableCreatinine",
        "kidneyReplacementTherapy",
    ):
        val = patient.get(bool_key)
        if val is not None and not isinstance(val, bool):
            errors.append(f"{tag}: encounter.patient.{bool_key} must be a boolean")
    for num_key in ("serumCreatinineMgDl", "weightKg", "heightCm"):
        val = patient.get(num_key)
        if val is not None and (not _is_finite_number(val) or val <= 0):
            errors.append(f"{tag}: encounter.patient.{num_key} must be a positive finite number")
    allergies = patient.get("activeAllergies")
    if allergies is not None:
        if not isinstance(allergies, list):
            errors.append(f"{tag}: encounter.patient.activeAllergies must be a list")
        else:
            for idx, item in enumerate(allergies):
                if (
                    not isinstance(item, dict)
                    or not isinstance(item.get("substance"), str)
                    or not item["substance"].strip()
                ):
                    errors.append(
                        f"{tag}: encounter.patient.activeAllergies[{idx}] must be {{substance: non-empty string}}"
                    )
    meds = patient.get("activeMedications")
    if meds is not None:
        if not isinstance(meds, list):
            errors.append(f"{tag}: encounter.patient.activeMedications must be a list")
        else:
            for idx, item in enumerate(meds):
                if (
                    not isinstance(item, dict)
                    or not isinstance(item.get("dcb"), str)
                    or not item["dcb"].strip()
                ):
                    errors.append(
                        f"{tag}: encounter.patient.activeMedications[{idx}] must be {{dcb: non-empty string, ...}}"
                    )
                elif "name" in item and item["name"] is not None and (
                    not isinstance(item["name"], str) or not item["name"].strip()
                ):
                    errors.append(
                        f"{tag}: encounter.patient.activeMedications[{idx}].name must be non-empty string"
                    )


def _validate_encounter(
    enc: Any,
    case_id: str,
    tag: str,
    min_turns: int,
    errors: list[str],
    warnings: list[str],
) -> tuple[list[Any], set[str], set[str]]:
    if not isinstance(enc, dict):
        errors.append(f"{tag}: missing encounter object")
        return [], set(), set()

    enc_date = enc.get("date")
    if enc_date is not None and (
        not isinstance(enc_date, str)
        or not re.match(
            r"^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$", enc_date
        )
    ):
        errors.append(f"{tag}: encounter.date must be YYYY-MM-DD or ISO-8601 datetime")

    _validate_patient(enc.get("patient"), tag, errors)

    noise = enc.get("noise")
    if noise is not None and (not _is_finite_number(noise) or noise < 0 or noise > 1):
        errors.append(f"{tag}: encounter.noise must be a finite number in [0, 1]")

    turns = enc.get("turns")
    valid_turns: list[Any] = []
    if not isinstance(turns, list) or not turns:
        errors.append(f"{tag}: encounter.turns must be a non-empty list")
    else:
        valid_turns = turns
        if len(turns) < min_turns:
            warnings.append(f"{tag}: only {len(turns)} turns (recommended >= {min_turns})")
        for idx, turn in enumerate(turns):
            if (
                not isinstance(turn, list)
                or len(turn) != 2
                or turn[0] not in ALLOWED_SPEAKERS
                or not isinstance(turn[1], str)
                or not turn[1].strip()
            ):
                errors.append(f"{tag}: encounter.turns[{idx}] must be [speaker, non-empty text]")

    source_ids: set[str] = set()
    for section_field, prefix in (
        ("manualSections", "manual"),
        ("structuredChartSections", "chart"),
    ):
        section_map = enc.get(section_field)
        if section_map is not None:
            if not isinstance(section_map, dict):
                errors.append(f"{tag}: encounter.{section_field} must be an object")
            else:
                for title, val in section_map.items():
                    if not isinstance(title, str) or not isinstance(val, str):
                        errors.append(
                            f"{tag}: encounter.{section_field} entries must map string -> string"
                        )
                    else:
                        source_ids.add(f"{prefix}-{fold_text(title).replace(' ', '-')}")

    raw_sources = enc.get("sources")
    if raw_sources is not None:
        if not isinstance(raw_sources, list):
            errors.append(f"{tag}: encounter.sources must be a list")
        else:
            for idx, src in enumerate(raw_sources):
                if not isinstance(src, dict):
                    errors.append(f"{tag}: encounter.sources[{idx}] must be an object")
                    continue
                if src.get("kind") not in ALLOWED_SOURCE_KINDS:
                    errors.append(f"{tag}: encounter.sources[{idx}].kind invalid")
                sid = src.get("id")
                if not isinstance(sid, str) or not sid.strip():
                    errors.append(f"{tag}: encounter.sources[{idx}].id invalid")
                else:
                    source_ids.add(sid)
                if not isinstance(src.get("title"), str) or not src["title"].strip():
                    errors.append(f"{tag}: encounter.sources[{idx}].title must be non-empty string")
                if not isinstance(src.get("text"), str) or not src["text"].strip():
                    errors.append(f"{tag}: encounter.sources[{idx}].text must be non-empty string")

    flagged_span_ids: set[str] = set()
    corrupt_per_turn: Counter[int] = Counter()
    raw_corrupt = enc.get("corrupt")
    if raw_corrupt is not None:
        if not isinstance(raw_corrupt, list):
            errors.append(f"{tag}: encounter.corrupt must be a list")
        else:
            for idx, entry in enumerate(raw_corrupt):
                if not isinstance(entry, dict):
                    errors.append(f"{tag}: encounter.corrupt[{idx}] must be an object")
                    continue
                turn_idx = entry.get("turn")
                if not _is_int(turn_idx) or turn_idx < 0 or turn_idx >= len(valid_turns):
                    errors.append(f"{tag}: encounter.corrupt[{idx}].turn out of range")
                    continue
                if not isinstance(entry.get("flag"), bool):
                    errors.append(f"{tag}: encounter.corrupt[{idx}].flag must be a boolean")
                src_from = entry.get("from")
                src_to = entry.get("to")
                if not isinstance(src_from, str) or not src_from or not isinstance(src_to, str) or not src_to:
                    errors.append(f"{tag}: encounter.corrupt[{idx}] requires non-empty 'from' and 'to'")
                    continue
                turn_item = valid_turns[turn_idx]
                if not isinstance(turn_item, list) or len(turn_item) < 2 or not isinstance(turn_item[1], str):
                    continue
                if src_from not in turn_item[1]:
                    errors.append(
                        f"{tag}: encounter.corrupt[{idx}].from {src_from!r} not found literally in turns[{turn_idx}]"
                    )
                if entry.get("flag") is True:
                    if src_from == src_to:
                        errors.append(f"{tag}: encounter.corrupt[{idx}] flagged but from == to")
                    span_id = entry.get("id") or f"u-{case_id}-{turn_idx}-{corrupt_per_turn[turn_idx]}"
                    flagged_span_ids.add(span_id)
                    corrupt_per_turn[turn_idx] += 1

    return valid_turns, source_ids, flagged_span_ids


def _validate_tasks(
    case: dict[str, Any],
    tasks: dict[str, Any],
    case_id: str,
    tag: str,
    turns: list[Any],
    source_ids: set[str],
    flagged_span_ids: set[str],
    catalogs: dict[str, Any],
    errors: list[str],
    warnings: list[str],
) -> None:
    valid_rx = set(catalogs.get("rxProtocolIds", []))
    valid_calcs = catalogs.get("calculators", {})
    valid_purposes = set(catalogs.get("documentPurposes", []))
    valid_kinds = set(catalogs.get("semanticFieldKinds", []))
    valid_statuses = set(catalogs.get("semanticFieldStatuses", []))

    # 1. freeAnamnesis
    free = tasks.get("freeAnamnesis")
    if free is not None:
        if not isinstance(free, dict):
            errors.append(f"{tag}: tasks.freeAnamnesis must be an object")
        else:
            for i, atom in enumerate(free.get("atoms") or []):
                validate_atom_schema(atom, f"{tag}.freeAnamnesis.atoms[{i}]", errors)
            for list_name in ("expectPendingUncertainties", "expectResolvedUncertainties"):
                for idx, span_id in enumerate(free.get(list_name) or []):
                    if span_id not in flagged_span_ids:
                        errors.append(
                            f"{tag}: freeAnamnesis.{list_name}[{idx}] references unknown acoustic span"
                        )

    # 2. semanticTemplate
    tpl = tasks.get("semanticTemplate")
    if tpl is not None:
        if not isinstance(tpl, dict) or not isinstance(tpl.get("fields"), list) or not tpl["fields"]:
            errors.append(f"{tag}: tasks.semanticTemplate requires non-empty fields[]")
        else:
            if not isinstance(tpl.get("title"), str) or not tpl["title"].strip():
                errors.append(f"{tag}: tasks.semanticTemplate.title must be non-empty string")
            if tpl.get("layout") is not None and tpl["layout"] not in ALLOWED_LAYOUTS:
                errors.append(f"{tag}: invalid semanticTemplate.layout")
            variants = tpl.get("variants")
            if variants is not None and (
                not isinstance(variants, list) or not all(v in ALLOWED_VARIANTS for v in variants)
            ):
                errors.append(f"{tag}: invalid semanticTemplate.variants")
            for i, field in enumerate(tpl["fields"]):
                fpath = f"{tag}.semanticTemplate.fields[{i}]"
                if not isinstance(field, dict):
                    errors.append(f"{fpath}: must be object")
                    continue
                if not isinstance(field.get("label"), str) or not field["label"].strip():
                    errors.append(f"{fpath}: label must be non-empty string")
                if not isinstance(field.get("instruction"), str) or not field["instruction"].strip():
                    errors.append(f"{fpath}: instruction must be non-empty string")
                if field.get("kind") is not None and field["kind"] not in valid_kinds:
                    errors.append(f"{fpath}: invalid kind {field['kind']!r}")
                if field.get("expectedStatus") not in valid_statuses:
                    errors.append(f"{fpath}: invalid expectedStatus {field.get('expectedStatus')!r}")
                for j, atom in enumerate(field.get("atoms") or []):
                    validate_atom_schema(atom, f"{fpath}.atoms[{j}]", errors)
                for sid in (field.get("requireSourceIds") or []) + (field.get("forbidSourceIds") or []):
                    if sid not in source_ids and not str(sid).startswith(f"ext-{case_id}-turn-"):
                        warnings.append(f"{fpath}: sourceId {sid!r} not in declared encounter sources")

    # 3. documents
    docs = tasks.get("documents")
    if docs is not None:
        if not isinstance(docs, list):
            errors.append(f"{tag}: tasks.documents must be an array")
        else:
            seen_doc_ids: set[str] = set()
            for i, doc in enumerate(docs):
                dpath = f"{tag}.documents[{i}]"
                if not isinstance(doc, dict):
                    errors.append(f"{dpath}: must be object")
                    continue
                did = doc.get("id")
                if not isinstance(did, str) or not did.strip() or did in seen_doc_ids:
                    errors.append(f"{dpath}: unique non-empty id required")
                else:
                    seen_doc_ids.add(did)
                if doc.get("purposeKind") not in valid_purposes:
                    errors.append(f"{dpath}: unknown purposeKind {doc.get('purposeKind')!r}")
                if not isinstance(doc.get("title"), str) or not doc["title"].strip():
                    errors.append(f"{dpath}: title must be non-empty string")
                if not isinstance(doc.get("prompt"), str) or not doc["prompt"].strip():
                    errors.append(f"{dpath}: prompt must be non-empty string")
                if doc.get("effort") is not None and doc["effort"] not in ALLOWED_EFFORTS:
                    errors.append(f"{dpath}: invalid effort {doc['effort']!r}")
                for j, atom in enumerate(doc.get("atoms") or []):
                    validate_atom_schema(atom, f"{dpath}.atoms[{j}]", errors)
                tf = doc.get("templateField")
                if tf is not None:
                    if not isinstance(tf, dict):
                        errors.append(f"{dpath}.templateField: must be an object")
                    else:
                        if not isinstance(tf.get("label"), str) or not tf["label"].strip():
                            errors.append(f"{dpath}.templateField: label must be non-empty string")
                        if not isinstance(tf.get("instruction"), str) or not tf["instruction"].strip():
                            errors.append(f"{dpath}.templateField: instruction must be non-empty string")
                        if tf.get("kind") is not None and tf["kind"] not in valid_kinds:
                            errors.append(f"{dpath}.templateField: invalid kind")
                        if tf.get("expectedStatus") is not None and tf["expectedStatus"] not in valid_statuses:
                            errors.append(f"{dpath}.templateField: invalid expectedStatus")

    # 4. prescriptions
    rx = tasks.get("prescriptions")
    if rx is not None:
        if not isinstance(rx, dict):
            errors.append(f"{tag}: tasks.prescriptions must be an object")
        else:
            expected_ids = rx.get("expectedProtocolIds")
            if not isinstance(expected_ids, list):
                errors.append(f"{tag}: prescriptions.expectedProtocolIds must be a list")
            else:
                for idx, protocol_id in enumerate(expected_ids):
                    if valid_rx and protocol_id not in valid_rx:
                        errors.append(
                            f"{tag}: unknown issuance-eligible Rx protocolId at index {idx}"
                        )
            outcome = rx.get("outcome")
            if not isinstance(outcome, dict) or outcome.get("kind") not in {
                "none",
                "eligible",
                "blocked",
                "renal_adjusted",
            }:
                errors.append(f"{tag}: invalid prescriptions.outcome")
            elif outcome["kind"] == "none" and expected_ids:
                warnings.append(f"{tag}: prescriptions outcome is 'none' but expectedProtocolIds is non-empty")
            elif outcome["kind"] == "blocked":
                codes = outcome.get("blockingCodes")
                if not isinstance(codes, list) or not codes or not all(isinstance(c, str) and c.strip() for c in codes):
                    errors.append(f"{tag}: prescriptions.outcome.blockingCodes must be a non-empty list of strings")
            elif outcome["kind"] == "renal_adjusted":
                dose = outcome.get("expectedDose")
                if (
                    not isinstance(dose, dict)
                    or not isinstance(dose.get("dcb"), str)
                    or not dose["dcb"].strip()
                    or not _is_finite_number(dose.get("value"))
                    or dose["value"] <= 0
                    or not isinstance(dose.get("unit"), str)
                    or not dose["unit"].strip()
                ):
                    errors.append(
                        f"{tag}: prescriptions.outcome.expectedDose must have {{dcb: str, value: >0, unit: str}}"
                    )

    # 5. scores
    scores = tasks.get("scores")
    if scores is not None:
        if not isinstance(scores, dict):
            errors.append(f"{tag}: tasks.scores must be an object")
        else:
            rd = scores.get("routingDistractor")
            if rd is not None and not isinstance(rd, bool):
                errors.append(f"{tag}: tasks.scores.routingDistractor must be a boolean")
            routed_ids = scores.get("expectedRoutedIds")
            if rd is True and isinstance(routed_ids, list) and len(routed_ids) > 0:
                errors.append(
                    f"{tag}: tasks.scores.routingDistractor=true conflicts with non-empty expectedRoutedIds"
                )
            if routed_ids is not None and not isinstance(routed_ids, list):
                errors.append(f"{tag}: tasks.scores.expectedRoutedIds must be a list")
            for cid in routed_ids if isinstance(routed_ids, list) else []:
                if valid_calcs and cid not in valid_calcs:
                    errors.append(f"{tag}: unknown routed calculatorId {cid!r}")
            extractions = scores.get("extractions")
            if extractions is not None and not isinstance(extractions, list):
                errors.append(f"{tag}: tasks.scores.extractions must be a list")
            for i, ext in enumerate(extractions if isinstance(extractions, list) else []):
                epath = f"{tag}.scores.extractions[{i}]"
                cid = ext.get("calculatorId") if isinstance(ext, dict) else None
                if not isinstance(cid, str) or (valid_calcs and cid not in valid_calcs):
                    errors.append(f"{epath}: unknown calculatorId {cid!r}")
                    continue
                if ext.get("expectedKind") not in {"computable", "partial", "domain_rejected"}:
                    errors.append(
                        f"{epath}: expectedKind must be 'computable', 'partial', or 'domain_rejected'"
                    )
                allowed_fields = set(valid_calcs.get(cid, {}).get("fieldIds", []))
                exp_fields = ext.get("expectedFields")
                if exp_fields is not None and not isinstance(exp_fields, dict):
                    errors.append(f"{epath}: expectedFields must be an object")
                    continue
                for fid, fexp in (exp_fields or {}).items():
                    if allowed_fields and fid not in allowed_fields:
                        errors.append(
                            f"{epath}: field {fid!r} not in calculator {cid!r} schema "
                            f"(valid: {sorted(allowed_fields)})"
                        )
                    if not isinstance(fexp, dict) or fexp.get("state") not in {
                        "Confirmed",
                        "ExplicitlyDenied",
                        "Missing",
                    }:
                        errors.append(f"{epath}.{fid}: invalid expected field state")
                    else:
                        if fexp["state"] == "Confirmed" and ("value" not in fexp or fexp["value"] is None):
                            errors.append(f"{epath}.{fid}: Confirmed field requires non-null 'value'")
                        if fexp.get("expectedSourceKind") is not None and (
                            fexp["expectedSourceKind"] not in ALLOWED_SCORE_SOURCE_KINDS
                        ):
                            errors.append(f"{epath}.{fid}: invalid expectedSourceKind")

    # 6. d1Decisions
    d1 = tasks.get("d1Decisions")
    if d1 is not None:
        if not isinstance(d1, dict) or not isinstance(d1.get("items"), list) or not d1["items"]:
            errors.append(f"{tag}: tasks.d1Decisions requires non-empty items[]")
        else:
            d1_limit = int(catalogs.get("d1ContextTokens", 4096))
            state_text = (
                d1["stateOverride"]
                if isinstance(d1.get("stateOverride"), str)
                else "\n".join(str(t[1]) for t in turns if isinstance(t, list) and len(t) == 2)
            )
            est_tokens = (len(state_text.encode("utf-8")) + 1) // 2
            tags = set(case.get("tags") or []) if isinstance(case.get("tags"), list) else set()
            if est_tokens > d1_limit - 128 and "d1-overflow-test" not in tags:
                warnings.append(
                    f"{tag}: d1Decisions estimated state ({est_tokens} tok) approaches/exceeds "
                    f"d1-2B limit ({d1_limit}); shorten state or add tag 'd1-overflow-test'"
                )
            seen_d1_ids: set[str] = set()
            for i, item in enumerate(d1["items"]):
                ipath = f"{tag}.d1Decisions.items[{i}]"
                if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"].strip():
                    errors.append(f"{ipath}: id must be non-empty string")
                    continue
                if item["id"] in seen_d1_ids:
                    errors.append(f"{ipath}: duplicate d1Decisions item id {item['id']!r}")
                seen_d1_ids.add(item["id"])
                q = item.get("question")
                e = item.get("expect")
                if (
                    not isinstance(q, dict)
                    or not isinstance(e, dict)
                    or q.get("type") not in ALLOWED_D1_TYPES
                    or q.get("type") != e.get("type")
                ):
                    errors.append(f"{ipath}: question.type and expect.type must both be noul/choice/score and match")
                    continue
                if not isinstance(q.get("instructions"), str) or not q["instructions"].strip():
                    errors.append(f"{ipath}: question.instructions must be non-empty string")
                qtype = q["type"]
                if qtype == "noul":
                    if not isinstance(e.get("expected"), bool):
                        errors.append(f"{ipath}: noul expect.expected must be a boolean")
                    thr = e.get("threshold")
                    if thr is not None and (not _is_finite_number(thr) or thr <= 0 or thr >= 1):
                        errors.append(f"{ipath}: noul expect.threshold must be in (0, 1)")
                elif qtype == "choice":
                    crit = q.get("criteria")
                    if (
                        not isinstance(crit, dict)
                        or not crit
                        or not all(isinstance(k, str) and isinstance(v, str) and v.strip() for k, v in crit.items())
                    ):
                        errors.append(f"{ipath}: choice question.criteria must be dict[str, str]")
                    allowed = e.get("allowedChoices")
                    if not isinstance(allowed, list) or not allowed or not all(isinstance(c, str) and c.strip() for c in allowed):
                        errors.append(f"{ipath}: choice expect.allowedChoices must be non-empty list[str]")
                elif qtype == "score":
                    crit = q.get("criteria")
                    if (
                        not isinstance(crit, list)
                        or not crit
                        or not all(isinstance(v, str) and v.strip() for v in crit)
                    ):
                        errors.append(f"{ipath}: score question.criteria must be list[str]")
                    min_s = e.get("minScore")
                    max_s = e.get("maxScore")
                    if not _is_finite_number(min_s) or not _is_finite_number(max_s) or min_s > max_s:
                        errors.append(f"{ipath}: score expect requires finite minScore <= maxScore")


def _validate_self_check(
    case: dict[str, Any],
    tasks: dict[str, Any],
    tag: str,
    require_self_check: bool,
    errors: list[str],
) -> None:
    self_check = case.get("selfCheck")
    has_text_tasks = any(tasks.get(k) for k in ("freeAnamnesis", "semanticTemplate", "documents"))
    if not (has_text_tasks and require_self_check):
        return
    if not isinstance(self_check, dict):
        errors.append(f"{tag}: missing selfCheck (goldOutputs + badOutputs required)")
        return
    golds = self_check.get("goldOutputs")
    bads = self_check.get("badOutputs")
    if not isinstance(golds, dict) or not golds:
        errors.append(f"{tag}: selfCheck.goldOutputs must be a non-empty dict")
    else:
        for target, gold_output in golds.items():
            gold_failures = evaluate_self_check_target(case, target, gold_output)
            if gold_failures:
                errors.append(
                    f"{tag}: selfCheck GOLD '{target}' FAILED assertions: {'; '.join(gold_failures)}"
                )
    if not isinstance(bads, list) or not bads:
        errors.append(f"{tag}: selfCheck.badOutputs must be a non-empty list")
    else:
        for idx, bad in enumerate(bads):
            if not isinstance(bad, dict) or "target" not in bad or "output" not in bad:
                errors.append(f"{tag}: selfCheck.badOutputs[{idx}] requires target and output")
                continue
            bad_failures = evaluate_self_check_target(case, bad["target"], bad["output"])
            if not bad_failures:
                errors.append(
                    f"{tag}: selfCheck BAD[{idx}] ('{bad['target']}' — {bad.get('reason', '')}) "
                    f"UNEXPECTEDLY PASSED all deterministic checks! Tighten atoms/canaries."
                )


def validate_case(
    case: Any,
    location: str,
    catalogs: dict[str, Any],
    require_self_check: bool,
    min_turns: int,
) -> tuple[list[str], list[str]]:
    errors: list[str] = []
    warnings: list[str] = []
    if not isinstance(case, dict):
        return [f"{location}: line must be a JSON object"], warnings

    if case.get("schemaVersion") != 1 or isinstance(case.get("schemaVersion"), bool):
        errors.append(f"{location}: schemaVersion must be 1")
    case_id = case.get("caseId")
    if not isinstance(case_id, str) or not case_id.strip():
        errors.append(f"{location}: caseId must be non-empty string")
        case_id = "<unknown>"
    tag = f"{location} ({case_id})"

    if case.get("cohort") not in ALLOWED_COHORTS:
        errors.append(f"{tag}: cohort must be 'development' or 'heldout'")
    for required_field in ("specialty", "title"):
        if not isinstance(case.get(required_field), str) or not case[required_field].strip():
            errors.append(f"{tag}: {required_field} must be non-empty string")

    meta = case.get("metamorphicOf")
    if meta is not None:
        if not isinstance(meta, dict) or not isinstance(meta.get("parentCaseId"), str):
            errors.append(f"{tag}: metamorphicOf.parentCaseId must be a string")
        elif meta.get("mutationKind") not in ALLOWED_MUTATION_KINDS:
            errors.append(f"{tag}: invalid metamorphicOf.mutationKind")

    # Anti-real-PII scan on serialized encounter text (never print detected values!)
    raw_encounter = json.dumps(case.get("encounter", {}), ensure_ascii=False)
    if REAL_EMAIL_DOMAIN_RE.search(raw_encounter):
        errors.append(f"{tag}: real consumer email domain detected; use @example.invalid")
    if any(
        _is_valid_non_placeholder_cpf("".join(match.groups()))
        for match in CPF_RE.finditer(raw_encounter)
    ):
        warnings.append(f"{tag}: valid-checksum CPF detected; prefer placeholder 000.000.000-00")

    turns, source_ids, flagged_span_ids = _validate_encounter(
        case.get("encounter"), case_id, tag, min_turns, errors, warnings
    )
    if not isinstance(case.get("encounter"), dict):
        return errors, warnings

    tasks = case.get("tasks")
    if not isinstance(tasks, dict) or not any(
        tasks.get(k)
        for k in ("freeAnamnesis", "semanticTemplate", "documents", "prescriptions", "scores", "d1Decisions")
    ):
        errors.append(f"{tag}: tasks must define at least one supported task block")
        return errors, warnings

    _validate_tasks(
        case, tasks, case_id, tag, turns, source_ids, flagged_span_ids, catalogs, errors, warnings
    )
    if not errors:
        _validate_self_check(case, tasks, tag, require_self_check, errors)

    return errors, warnings


def discover_files(inputs: list[str]) -> list[Path]:
    files: list[Path] = []
    for raw in inputs:
        path = Path(raw)
        if not path.exists():
            raise FileNotFoundError(f"Path not found: {path}")
        if path.is_file():
            files.append(path)
        elif path.is_dir():
            files.extend(sorted(path.rglob("*.jsonl")))
    return sorted(set(files))


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Validate Pluma Health external JSONL benchmark batches without LLM-as-a-judge."
    )
    parser.add_argument("paths", nargs="+", help="One or more .jsonl files or directories")
    parser.add_argument(
        "--catalogs",
        default="catalogs.json",
        help="Path to catalogs.json exported from pluma-health (default: catalogs.json)",
    )
    parser.add_argument(
        "--allow-missing-selfcheck",
        action="store_true",
        help="Do not require selfCheck.goldOutputs/badOutputs on text tasks",
    )
    parser.add_argument(
        "--min-turns",
        type=int,
        default=6,
        help="Warn if a case has fewer than N transcript turns (default: 6)",
    )
    parser.add_argument(
        "--strict-warnings",
        action="store_true",
        help="Treat warnings as errors",
    )
    args = parser.parse_args()

    catalogs_path = Path(args.catalogs)
    if not catalogs_path.exists():
        print(f"ERROR: catalogs file not found: {catalogs_path}", file=sys.stderr)
        return 2
    catalogs = json.loads(catalogs_path.read_text(encoding="utf-8-sig"))

    files = discover_files(args.paths)
    if not files:
        print("ERROR: no .jsonl files found", file=sys.stderr)
        return 2

    all_errors: list[str] = []
    all_warnings: list[str] = []
    seen_case_ids: set[str] = set()
    seen_transcripts: dict[str, str] = {}
    metamorphic_parents: list[tuple[str, str]] = []
    cohorts: Counter[str] = Counter()
    specialties: Counter[str] = Counter()
    task_counts: Counter[str] = Counter()
    total_cases = 0

    for file_path in files:
        for line_no, raw_line in enumerate(
            file_path.read_text(encoding="utf-8-sig").splitlines(), 1
        ):
            stripped = raw_line.strip()
            if not stripped or stripped.startswith("//"):
                continue
            loc = f"{file_path}:{line_no}"
            try:
                case = json.loads(stripped, parse_constant=_reject_non_finite_json)
            except (json.JSONDecodeError, ValueError) as exc:
                all_errors.append(f"{loc}: invalid JSON: {exc}")
                continue

            total_cases += 1
            errors, warnings = validate_case(
                case,
                loc,
                catalogs,
                require_self_check=not args.allow_missing_selfcheck,
                min_turns=args.min_turns,
            )
            all_errors.extend(errors)
            all_warnings.extend(warnings)

            if not isinstance(case, dict):
                continue

            cid = case.get("caseId")
            if isinstance(cid, str):
                if cid in seen_case_ids:
                    all_errors.append(f"{loc}: duplicate caseId {cid!r}")
                seen_case_ids.add(cid)
            cohorts[str(case.get("cohort", "?"))] += 1
            specialties[str(case.get("specialty", "?"))] += 1

            meta = case.get("metamorphicOf")
            if isinstance(meta, dict) and isinstance(meta.get("parentCaseId"), str) and isinstance(cid, str):
                metamorphic_parents.append((cid, meta["parentCaseId"]))

            enc = case.get("encounter")
            turns = enc.get("turns") if isinstance(enc, dict) else None
            if isinstance(turns, list) and turns and not meta:
                thash = hashlib.sha256(
                    fold_text(
                        " ".join(str(t[1]) for t in turns if isinstance(t, list) and len(t) == 2)
                    ).encode("utf-8")
                ).hexdigest()
                if thash in seen_transcripts:
                    all_errors.append(
                        f"{loc} ({cid}): duplicate transcript with {seen_transcripts[thash]} "
                        f"(if intentional mutation, declare metamorphicOf)"
                    )
                else:
                    seen_transcripts[thash] = str(cid)

            tasks = case.get("tasks")
            if isinstance(tasks, dict):
                for key in ("freeAnamnesis", "semanticTemplate", "prescriptions", "scores", "d1Decisions"):
                    if tasks.get(key):
                        task_counts[key] += 1
                docs = tasks.get("documents")
                if isinstance(docs, list) and docs:
                    task_counts["documents"] += len(docs)

    for child_id, parent_id in metamorphic_parents:
        if parent_id not in seen_case_ids:
            all_warnings.append(
                f"metamorphic case {child_id!r} references parentCaseId {parent_id!r} not in current batch"
            )

    print(f"Files checked: {len(files)} | Cases: {total_cases}")
    print(f"Cohorts: {dict(cohorts)}")
    print(f"Tasks:   {dict(task_counts)}")
    print(f"Specialties ({len(specialties)}): {dict(specialties.most_common(12))}")
    if all_warnings:
        print(f"\nWarnings ({len(all_warnings)}):")
        for w in all_warnings:
            print(f"  WARN: {w}")
    if all_errors:
        print(f"\nErrors ({len(all_errors)}):", file=sys.stderr)
        for err in all_errors:
            print(f"  ERROR: {err}", file=sys.stderr)
        return 1
    if args.strict_warnings and all_warnings:
        return 1
    print("\nOK: all deterministic schema, catalog, and selfCheck assertions passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
