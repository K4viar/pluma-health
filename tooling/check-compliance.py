"""Verify Brazil control evidence, not legal compliance. See docs/compliance/README.md."""
import argparse
import json
import re
import subprocess
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


def brazil_today():
    try:
        tz = ZoneInfo("America/Sao_Paulo")
    except ZoneInfoNotFoundError:
        tz = timezone(timedelta(hours=-3))
    return datetime.now(tz).date()

ROOT = Path(__file__).resolve().parents[1]
MATRIX = ROOT / "docs/compliance/brazil.json"
REQUIRED = {
    "id-emissao", "atestado", "pdf-assinado", "vidaas", "rx-sncr",
    "rx-ret", "teleconsulta", "ia-escolha", "ia-dados", "acesso", "guarda",
}
BOUNDARIES = {
    "rx-sncr": ("not-supported", "simbolica"),
    "rx-ret": ("not-supported", "simbolica"),
    "pdf-assinado": ("external-acceptance", "pdf"),
    "vidaas": ("external-acceptance", "canal"),
}
STATUS = {"partial", "not-supported", "external-acceptance", "tested-control"}
AUTHORITIES = {
    "www.planalto.gov.br", "sistemas.cfm.org.br", "validar.iti.gov.br",
    "anvisalegis.datalegis.net", "www.gov.br",
}


def ensure(condition, message):
    if not condition:
        raise ValueError(message)


def iso_day(value):
    result = date.fromisoformat(value)
    ensure(result.isoformat() == value, f"Use ISO YYYY-MM-DD: {value}")
    return result


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def evidence_path(root, raw):
    ensure(nonempty(raw) and not Path(raw).is_absolute(), f"Invalid path: {raw}")
    path = (root / raw).resolve(strict=True)
    ensure(path.is_relative_to(root) and path.is_file(), f"Not a repository file: {raw}")
    return path


def validate(matrix, root, today):
    ensure(iso_day(matrix["reviewedOn"]) <= today, "Review date is in the future")
    cases = matrix["cases"]
    sources = matrix["sources"]
    for key, source in sources.items():
        url = urlsplit(source["url"])
        ensure(nonempty(source.get("applicability")), f"{key}: validity or guidance date missing")
        ensure(url.scheme == "https" and url.netloc in AUTHORITIES and nonempty(source["title"]),
               f"Not an official HTTPS source: {key}")
    ids = set()
    used = set()
    expected = set()
    for row in matrix["requirements"]:
        key = row["id"]
        ensure(nonempty(key) and key not in ids, f"Duplicate or missing requirement id: {key}")
        ids.add(key)
        ensure(row["status"] in STATUS, f"{key}: status must describe a control, not approval")
        ensure(all(nonempty(row[k]) for k in ("mode", "rule", "limit")), f"{key}: scope/limit missing")
        ensure(isinstance(row["authority"], dict) and row["authority"]
               and all(ref in sources and nonempty(section) for ref, section in row["authority"].items()),
               f"{key}: unresolved authority/section")
        if key == "rx-ret" or "reviewBy" in row:
            ensure(iso_day(row["reviewBy"]) >= today, f"{key}: dated rule expired; review official text")
        ensure(isinstance(row["controls"], list) and row["controls"], f"{key}: missing controls")
        for control in row["controls"]:
            raw, _, anchor = control.partition("#")
            ensure(raw.startswith(("apps/", "packages/")) and nonempty(anchor), f"Control expected: {control}")
            ensure(anchor in evidence_path(root, raw).read_text("utf8"), f"Control not found: {control}")
        ensure(isinstance(row["cases"], list) and row["cases"] and set(row["cases"]) <= cases.keys(),
               f"{key}: invalid behavioral evidence")
        if key in BOUNDARIES:
            status, scenario = BOUNDARIES[key]
            ensure(row["status"] == status and scenario in row["cases"],
                   f"{key}: capability claim contradicts the tested boundary")
        used.update(row["cases"])
    ensure(REQUIRED <= ids, f"Required scope missing: {sorted(REQUIRED - ids)}")
    ensure(used == cases.keys(), "Orphaned evidence case")
    for case in cases.values():
        raw, name = case["file"], case["name"]
        ensure(raw.endswith(".test.ts") and nonempty(name), f"Invalid Bun test: {case}")
        evidence_path(root, raw)
        ensure((raw, name) not in expected, f"Duplicate evidence case: {case}")
        expected.add((raw, name))
    return expected


def check_report(path, expected):
    observed = set()
    for node in ElementTree.parse(path).iter("testcase"):
        case = (node.get("file", "").replace("\\", "/").removeprefix("./"), node.get("name"))
        if case not in expected:
            continue
        ensure(case not in observed and not list(node) and int(node.get("assertions", "0")) > 0,
               f"Evidence not an asserted passing test: {case}")
        observed.add(case)
    ensure(observed == expected, f"Missing passing evidence: {sorted(expected - observed)}")


def run_evidence(expected, report):
    files = sorted({f"./{file}" for file, _ in expected})
    pattern = "^(" + "|".join(sorted({re.escape(name) for _, name in expected})) + ")$"
    subprocess.run(["bun", "test", *files, "--timeout=60000", "--test-name-pattern", pattern, "--reporter=junit",
                    f"--reporter-outfile={report}"], cwd=ROOT, check=True)
    check_report(report, expected)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--inventory", action="store_true", help="check only traceability, not behavior")
    group.add_argument("--junit", type=Path, help="check a fresh Bun JUnit report from this checkout instead of rerunning")
    parser.add_argument("--shard", nargs="+", help="expected files assigned to this CI report")
    args = parser.parse_args()
    if args.shard and not args.junit:
        parser.error("--shard requires --junit")
    matrix = json.loads(MATRIX.read_text("utf8"))
    cases = validate(matrix, ROOT, brazil_today())
    if args.inventory:
        print(f"{len(matrix['requirements'])} requirements linked; behavior NOT executed.")
        return
    if args.junit:
        if args.shard:
            cases = {case for case in cases if case[0] in args.shard}
            ensure(cases, "No evidence assigned to this shard")
        check_report(args.junit, cases)
    else:
        with tempfile.TemporaryDirectory() as temp:
            run_evidence(cases, Path(temp) / "evidence.xml")
    print(f"{len(matrix['requirements'])} scoped requirements; {len(cases)} synthetic evidence cases passed in this run. Not certification.")


if __name__ == "__main__":
    main()
