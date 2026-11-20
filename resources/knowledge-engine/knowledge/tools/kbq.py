"""Read-only query CLI for the DD-07 0.2 series packages (PoC).

A series package is opened once by id, version and content fingerprint. The
peripheral section references system records in the same package; there is no
cross-package dependency in 0.2.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = ROOT / "packages"
REPO = ROOT.parent
DD01_SCHEMA = REPO / "docs/mcu-studio/design/DD-01-知识包与查询契约.schema.json"

MEANING = {
    "known": "在声明的范围内找到适用记录；不表示板卡可用或证据已复核。",
    "unknown": "覆盖或证据不足，不能据此判断支持或不支持。",
    "conflict": "适用记录或所选组合互相矛盾，需按冲突项处理。",
    "unsupported": "在声明范围内有明确否定依据；范围外不适用。",
}
DEEP_PROFILE = "mcu-kb-deep/0.4"


class QueryError(Exception):
    def __init__(self, reason: str, detail: str = ""):
        super().__init__(detail or reason)
        self.reason = reason
        self.detail = detail


def canonical(obj) -> str:
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def fingerprint(files, sections, inputs, dependencies, structure_profile=None) -> str:
    payload = {"format_version": "mcu-kb/0.2", "files": files, "sections": sections,
               "inputs": inputs, "dependencies": dependencies}
    if structure_profile is not None:
        payload["structure_profile"] = structure_profile
    return "sha256:" + hashlib.sha256(canonical(payload).encode("utf-8")).hexdigest()


def is_deep_manifest(manifest: dict) -> bool:
    """A 0.4.1 package cannot downgrade to legacy validation by dropping the marker."""
    if manifest.get("structure_profile") == DEEP_PROFILE:
        return True
    version = manifest.get("package", {}).get("version")
    return isinstance(version, str) and version.startswith("0.4.1")


def collect_evidence_refs(value) -> list:
    refs = []
    if isinstance(value, dict):
        for key, item in value.items():
            if key == "evidence_refs":
                if isinstance(item, list):
                    refs.extend(ref for ref in item if isinstance(ref, str))
                elif isinstance(item, str):
                    refs.append(item)
            elif key.endswith("_evidence"):
                if isinstance(item, dict):
                    for nested in item.values():
                        if isinstance(nested, list):
                            refs.extend(ref for ref in nested if isinstance(ref, str))
                        elif isinstance(nested, str):
                            refs.append(nested)
            else:
                refs.extend(collect_evidence_refs(item))
    elif isinstance(value, list):
        for item in value:
            refs.extend(collect_evidence_refs(item))
    return refs


def load_pkg(path: Path) -> dict:
    path = Path(path).resolve()
    manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("format_version") != "mcu-kb/0.2":
        raise QueryError("package_incompatible", f"unsupported format {manifest.get('format_version')}")
    listed = {}
    for entry in manifest["files"]:
        if entry["path"] in listed:
            raise QueryError("package_corrupt", f"duplicate file entry: {entry['path']}")
        listed[entry["path"]] = entry
    section_ids = [section["id"] for section in manifest["sections"]]
    if len(section_ids) != len(set(section_ids)):
        raise QueryError("package_corrupt", "duplicate section id")
    if section_ids.count("system") != 1:
        raise QueryError("package_corrupt", "exactly one system section is required")
    for required in ("evidence.json", "NOTICE.md"):
        if required not in listed:
            raise QueryError("package_corrupt", f"required manifest file missing: {required}")
    if manifest.get("notice") != "NOTICE.md":
        raise QueryError("package_corrupt", "manifest notice must be NOTICE.md")
    for section in manifest["sections"]:
        required = {f"{section['id']}/core.json", f"{section['id']}/dialect.json"}
        absent = sorted(required - set(section.get("files", [])))
        if absent:
            raise QueryError("package_corrupt",
                             f"section {section['id']} missing required file: {absent[0]}")
        for relative in section.get("files", []):
            if relative not in listed:
                raise QueryError("package_corrupt", f"section file not listed: {relative}")
    for entry in manifest["files"]:
        target = path / entry["path"]
        if not target.is_file():
            raise QueryError("package_corrupt", f"missing {entry['path']}")
        if hashlib.sha256(target.read_bytes()).hexdigest() != entry["sha256"]:
            raise QueryError("package_corrupt", f"hash mismatch {entry['path']}")
    actual = fingerprint(manifest["files"], manifest["sections"], manifest["inputs"],
                         manifest["dependencies"], manifest.get("structure_profile"))
    if actual != manifest["content_fingerprint"]:
        raise QueryError("package_corrupt", "content fingerprint mismatch")
    evidence = json.loads((path / "evidence.json").read_text(encoding="utf-8"))
    source_ids = set(evidence.get("sources", {}))
    evidence_ids = set(evidence.get("evidence", {}))
    for evidence_id, entry in evidence.get("evidence", {}).items():
        source_ref = entry.get("source_ref")
        if not isinstance(source_ref, str) or source_ref not in source_ids:
            raise QueryError("package_corrupt", f"evidence {evidence_id} source not in sources: {source_ref}")
    for input_entry in manifest.get("inputs", []):
        if input_entry.get("source_id") not in source_ids:
            raise QueryError("package_corrupt",
                             f"manifest input not in evidence sources: {input_entry.get('source_id')}")
    for section in manifest["sections"]:
        for source_id in section.get("source_refs", []):
            if source_id not in source_ids:
                raise QueryError("package_corrupt", f"section source not in evidence: {source_id}")
    sections = {}
    for section in manifest["sections"]:
        core_rel = f"{section['id']}/core.json"
        dialect_rel = f"{section['id']}/dialect.json"
        core = json.loads((path / core_rel).read_text(encoding="utf-8"))
        dialect = json.loads((path / dialect_rel).read_text(encoding="utf-8"))
        sections[section["id"]] = {"meta": section, "core": core, "dialect": dialect}
    system_scope = sections["system"]["core"].get("scope", {}).get("scope_id")
    if not system_scope:
        raise QueryError("package_corrupt", "system scope is not defined")
    defined_scopes = {system_scope}
    for section_id, section in sections.items():
        own_scope = section["core"].get("scope", {}).get("scope_id")
        if own_scope is not None and own_scope != system_scope:
            raise QueryError("package_corrupt", f"section {section_id} scope not defined: {own_scope}")
        scope_ref = section["core"].get("scope_ref")
        if scope_ref is not None and scope_ref not in defined_scopes:
            raise QueryError("package_corrupt", f"section {section_id} scope not defined: {scope_ref}")
        for scope in section["meta"].get("scope_refs", []):
            if scope not in defined_scopes:
                raise QueryError("package_corrupt", f"section {section_id} scope not defined: {scope}")
        refs = set(collect_evidence_refs(section["core"]) + collect_evidence_refs(section["dialect"]))
        for ref in sorted(refs):
            if ref not in evidence_ids:
                raise QueryError("package_corrupt", f"section {section_id} evidence not defined: {ref}")
    return {
        "dir": path,
        "manifest": manifest,
        "sections": sections,
        "system": sections["system"],
        "evidence": evidence,
    }


def target_from_scope(pkg: dict) -> dict:
    scope = pkg["system"]["core"].get("scope", {})
    parts = scope.get("part_numbers") or []
    sdks = scope.get("sdk_versions") or []
    return {
        "vendor": scope.get("vendor"),
        "family": scope.get("family"),
        "part": parts[0] if len(parts) == 1 else None,
        "package": scope.get("package"),
        "revision": scope.get("revision"),
        "sdk_version": sdks[0] if len(sdks) == 1 else None,
    }


def requested_target(pkg: dict, args) -> dict:
    target = target_from_scope(pkg)
    if args.vendor is not None:
        target["vendor"] = args.vendor
    if args.family is not None:
        target["family"] = args.family
    if args.part is not None:
        target["part"] = args.part
    if args.package_name is not None:
        target["package"] = args.package_name
    return target


def check_binding(pkg: dict, args) -> dict:
    scope = pkg["system"]["core"].get("scope", {})
    ref = pkg_ref(pkg)
    target = requested_target(pkg, args)
    if args.package_ref:
        raw_id, _, raw_fp = args.package_ref.partition("#")
        wanted_id, _, wanted_version = raw_id.partition("@")
        if (wanted_id and wanted_id != ref["id"]) or (wanted_version and wanted_version != ref["version"]):
            raise QueryError("package_unavailable", f"requested {raw_id}, loaded {ref['id']}@{ref['version']}")
        if raw_fp and raw_fp != ref["content_fingerprint"]:
            raise QueryError("package_corrupt", "requested fingerprint does not match loaded package")
    if target["vendor"] != scope.get("vendor"):
        raise QueryError("scope_not_covered", f"vendor {target['vendor']} not in scope")
    if target["family"] != scope.get("family"):
        raise QueryError("scope_not_covered", f"family {target['family']} not in scope")
    if target["part"] is not None and target["part"] not in (scope.get("part_numbers") or []):
        raise QueryError("scope_not_covered", f"part {target['part']} not covered")
    if target["package"] is not None and target["package"] != scope.get("package"):
        raise QueryError("scope_not_covered", f"package {target['package']} not covered")
    return target


def peripheral_of(pkg: dict, instance: str | None = None) -> dict:
    for section_id, section in pkg["sections"].items():
        if section["meta"].get("kind") != "peripheral":
            continue
        peripheral = section["core"].get("peripheral", {})
        instances = peripheral.get("instances") or ([peripheral["instance"]]
                                                     if peripheral.get("instance") else [])
        if instance is None or instance in instances:
            return section
    raise QueryError("instance_not_covered", f"no peripheral section for {instance}")


def pkg_ref(pkg: dict) -> dict:
    manifest = pkg["manifest"]
    return {"id": manifest["package"]["id"], "version": manifest["package"]["version"],
            "content_fingerprint": manifest["content_fingerprint"]}


def envelope(status: str, reason, data: dict, pkg: dict, diagnostics=None) -> dict:
    return {
        "contract": "mcu-kb-query/0.2",
        "package": pkg_ref(pkg),
        "target": pkg.get("query_target"),
        "status": status,
        "reason": reason,
        "data": data,
        "diagnostics": diagnostics or [],
        "meaning": MEANING[status],
    }


def find(items, key, value):
    for item in items:
        if item.get(key) == value:
            return item
    return None


def query_resources(pkg: dict, instance: str) -> dict:
    peripheral = peripheral_of(pkg, instance)
    core = peripheral["core"].get("peripheral", {})
    resources = core.get("resources")
    canonical = isinstance(resources, dict)
    if canonical:
        refs = resources.get(instance)
    else:
        refs = core.get("resource_refs", {}) or {}
    system = pkg["system"]["core"]
    data = {"instance": instance, "instances": core.get("instances") or
            ([core.get("instance")] if core.get("instance") else []),
            "class": core.get("class"),
            "scope_id": peripheral["core"].get("scope_ref"), "section": peripheral["meta"]["id"],
            "resource_source": "resources" if canonical else "resource_refs",
            "clock": None, "gate": None, "routes": [], "irq": None,
            "dma": {"requests": [], "bindings": []},
            "gaps": core.get("gaps", []) + system.get("gaps", []), "missing": []}

    if canonical and refs is None:
        data["missing"].append(f"resources:{instance}")
        return envelope("unknown", "resources_not_covered", data, pkg)
    if canonical and not refs:
        data["missing"].append("resources")
        return envelope("unknown", "resources_not_covered", data, pkg)
    refs = refs or {}

    node = find(system.get("clock", {}).get("nodes", []), "id", refs.get("clock_node"))
    gate = find(system.get("gates", []), "id", refs.get("clock_gate"))
    data["clock"] = node
    data["gate"] = gate
    if not node and refs.get("clock_node"):
        data["missing"].append(f"clock_node:{refs.get('clock_node')}")
    elif not node:
        data["missing"].append("clock_node" if canonical else "clock_node:None")
    if not gate and refs.get("clock_gate"):
        data["missing"].append(f"clock_gate:{refs.get('clock_gate')}")
    elif not gate:
        data["missing"].append("clock_gate" if canonical else "clock_gate:None")

    for route_id in refs.get("routes", []):
        route = find(system.get("routes", []), "id", route_id)
        if route:
            data["routes"].append(route)
        else:
            data["missing"].append(f"route:{route_id}")

    irq = find(system.get("irqs", []), "id", refs.get("irq"))
    data["irq"] = irq
    if refs.get("irq") and not irq:
        data["missing"].append(f"irq:{refs.get('irq')}")

    for request_id in refs.get("dma_requests", []):
        request = find(system.get("dma", {}).get("requests", []), "id", request_id)
        if request:
            data["dma"]["requests"].append(request)
            for binding in system.get("dma", {}).get("bindings", []):
                if binding.get("request_ref") == request_id:
                    data["dma"]["bindings"].append(binding)
        else:
            data["missing"].append(f"dma_request:{request_id}")

    if data["missing"]:
        if any(item == "routes" or item.startswith("route:") for item in data["missing"]):
            reason = "route_not_covered"
        elif canonical:
            reason = "resources_not_covered"
        else:
            reason = "instance_not_covered"
        return envelope("unknown", reason, data, pkg)
    if not refs.get("routes"):
        data["missing"].append("routes")
        return envelope("unknown", "route_not_covered", data, pkg)
    return envelope("known", None, data, pkg)


def evaluate_when(edge: dict, facts: dict):
    when = edge.get("when") or {}
    missing = sorted(key for key in when if key not in facts)
    mismatch = [{"fact": key, "expected": when[key], "actual": facts[key]}
                for key in sorted(when) if key in facts and facts[key] != when[key]]
    return missing, mismatch


def query_clock_path(pkg: dict, target: str, selections: dict) -> dict:
    core = pkg["system"]["core"]
    clock = core.get("clock", {})
    nodes = {node["id"]: node for node in clock.get("nodes", [])}
    edges = clock.get("edges", [])
    disconnects = clock.get("disconnects", [])
    facts = core.get("scope", {}).get("facts", {}) or {}
    scope_id = core.get("scope", {}).get("scope_id")
    if target not in nodes:
        raise QueryError("clock_path_incomplete", f"unknown clock node {target}")

    def fail(reason, data):
        data.setdefault("scope_id", scope_id)
        return envelope("unknown", reason, data, pkg)

    chain, missing = [], []
    current = target
    seen = set()
    while True:
        if current in seen:
            raise QueryError("clock_path_incomplete", "clock graph cycle")
        seen.add(current)
        node = nodes[current]
        if node.get("kind") == "source":
            break
        incoming = [edge for edge in edges if edge.get("to") == current]
        selectors = sorted({edge["selector_ref"] for edge in incoming if edge.get("selector_ref")})
        if selectors:
            absent = [selector for selector in selectors if selector not in selections]
            if absent:
                missing.extend({"selector_ref": selector, "node": current} for selector in absent)
                return fail("clock_path_incomplete", {"path": [target], "missing": missing})
            matching = [edge for edge in incoming
                        if edge.get("selector_ref") in selections
                        and edge.get("value") == selections[edge["selector_ref"]]]
            if not matching:
                for item in disconnects:
                    if (item.get("to") == current
                            and selections.get(item.get("selector_ref")) == item.get("value")):
                        return envelope("known", None,
                                        {"path": [target], "disconnected": True,
                                         "reason": item.get("reason"), "freq_hz": None,
                                         "scope_id": scope_id}, pkg)
                return envelope("conflict", "selection_mismatch",
                                {"path": [target], "selections": selections,
                                 "scope_id": scope_id}, pkg)
            missing_by_edge, applicable, mismatched = {}, [], []
            for candidate in matching:
                missing_facts, mismatch = evaluate_when(candidate, facts)
                if missing_facts:
                    missing_by_edge[candidate["id"]] = missing_facts
                elif mismatch:
                    mismatched.append({"edge": candidate["id"], "conditions": mismatch})
                else:
                    applicable.append(candidate)
            if missing_by_edge:
                return fail("fixed_fact_missing",
                            {"path": [target], "missing_by_edge": missing_by_edge})
            if not applicable:
                return fail("clock_path_incomplete",
                            {"path": [target], "path_missing_at": current,
                             "condition_mismatch": mismatched})
            if len(applicable) > 1:
                return fail("clock_path_incomplete",
                            {"path": [target], "ambiguous_edges": [item["id"] for item in applicable]})
            edge = applicable[0]
        else:
            if not incoming:
                return fail("clock_path_incomplete", {"path": [target], "path_missing_at": current})
            missing_by_edge, applicable, mismatched = {}, [], []
            for candidate in incoming:
                missing_facts, mismatch = evaluate_when(candidate, facts)
                if missing_facts:
                    missing_by_edge[candidate["id"]] = missing_facts
                elif mismatch:
                    mismatched.append({"edge": candidate["id"], "conditions": mismatch})
                else:
                    applicable.append(candidate)
            if missing_by_edge:
                return fail("fixed_fact_missing",
                            {"path": [target], "missing_by_edge": missing_by_edge})
            if not applicable:
                return fail("clock_path_incomplete",
                            {"path": [target], "path_missing_at": current,
                             "condition_mismatch": mismatched})
            if len(applicable) > 1:
                return fail("clock_path_incomplete",
                            {"path": [target], "ambiguous_edges": [item["id"] for item in applicable]})
            edge = applicable[0]
        chain.append(edge)
        current = edge["from"]

    ordered = list(reversed(chain))
    path = [ordered[0]["from"]] + [edge["to"] for edge in ordered] if ordered else [target]
    source_freq = nodes[path[0]].get("freq_hz")
    if source_freq is None:
        return fail("frequency_unknown", {"path": path, "edges": [edge["id"] for edge in ordered],
                                         "source": path[0]})
    freq = Fraction(str(source_freq))
    for edge in ordered:
        child = nodes[edge["to"]]
        if child.get("kind") not in ("divider", "multiplier"):
            continue
        ratio = edge.get("ratio")
        if isinstance(ratio, bool) or not isinstance(ratio, (int, float)) or ratio <= 0:
            return fail("clock_path_incomplete",
                        {"path": path, "missing": [{"edge": edge["id"], "field": "ratio"}]})
        if child["kind"] == "multiplier" and ratio <= 1:
            return fail("clock_path_incomplete",
                        {"path": path, "invalid_ratio": {"edge": edge["id"], "ratio": ratio}})
        if child["kind"] == "divider":
            freq /= Fraction(str(ratio))
        else:
            freq *= Fraction(str(ratio))
    value = int(freq) if freq.denominator == 1 else float(freq)
    return envelope("known", None, {"path": path, "edges": [edge["id"] for edge in ordered],
                                    "freq_hz": value, "scope_id": scope_id}, pkg)


def query_pinout(pkg: dict, pad: str | None) -> dict:
    core = pkg["system"]["core"]
    pads = core.get("pads", [])
    if pad:
        pads = [item for item in pads if item.get("pad") == pad]
        if not pads:
            return envelope("unknown", "package_pin_missing", {"pad": pad}, pkg)
    rows = []
    for item in pads:
        pad_name = item["pad"]
        rows.append({"pad": pad_name, "capabilities": item.get("capabilities", []),
                     "bonds": [bond for bond in core.get("pad_bonds", []) if bond.get("pad") == pad_name],
                     "routes": [route for route in core.get("routes", []) if route.get("pad") == pad_name]})
    return envelope("known", None, {"package": core.get("scope", {}).get("package"),
                                    "scope_id": core.get("scope", {}).get("scope_id"),
                                    "pads": rows}, pkg)


def query_assess(pkg: dict, route_ids: list[str], selections: dict, roles=("tx", "rx")) -> dict:
    if not route_ids:
        return envelope("unknown", "route_not_covered", {"detail": "no routes given"}, pkg)
    core = pkg["system"]["core"]
    routes = []
    for route_id in route_ids:
        route = find(core.get("routes", []), "id", route_id)
        if not route:
            return envelope("unknown", "route_not_covered", {"route": route_id}, pkg)
        routes.append(route)

    deep = is_deep_manifest(pkg["manifest"])
    pending = []
    for route in routes:
        status = route.get("evidence_status")
        if status == "source_checked":
            continue
        if status is None and not deep:
            continue
        pending.append(route)
    if pending:
        return envelope("unknown", "route_evidence_pending",
                        {"selected_routes": route_ids,
                         "pending_routes": [route["id"] for route in pending],
                         "evidence_refs": sorted({ref for route in pending
                                                  for ref in route.get("evidence_refs", [])}),
                         "gaps": ["route_evidence_pending"],
                         "scope_id": core.get("scope", {}).get("scope_id")}, pkg)

    facts = core.get("scope", {}).get("facts", {}) or {}
    for route in routes:
        missing_facts, mismatch = evaluate_when(route, facts)
        if missing_facts:
            return envelope("unknown", "fixed_fact_missing",
                            {"route": route["id"], "missing_facts": missing_facts,
                             "selected_routes": route_ids,
                             "scope_id": core.get("scope", {}).get("scope_id")}, pkg)
        if mismatch:
            return envelope("conflict", "fact_mismatch",
                            {"route": route["id"], "facts": mismatch,
                             "selected_routes": route_ids,
                             "scope_id": core.get("scope", {}).get("scope_id")}, pkg)

    if len({route.get("instance") for route in routes}) > 1:
        return envelope("conflict", "instance_conflict",
                        {"instances": sorted({route.get("instance") for route in routes})}, pkg)

    found_roles = {route.get("role") for route in routes if route.get("role")}
    missing_roles = [role for role in roles if role not in found_roles]
    if missing_roles:
        return envelope("unknown", "role_missing", {"missing": missing_roles, "selected_routes": route_ids}, pkg)

    expected, pads = {}, {}
    for route in routes:
        if route.get("pad") in pads.values():
            return envelope("conflict", "role_or_pad_conflict",
                            {"pad": route.get("pad"), "selected_routes": route_ids}, pkg)
        pads.setdefault(route.get("signal"), route.get("pad"))
        for selector, value in route.get("requires", {}).items():
            if selector in expected and expected[selector] != value:
                return envelope("conflict", "selector_conflict",
                                {"selector": selector, "conflict_selectors": [selector],
                                 "values": [expected[selector], value],
                                 "selected_routes": route_ids,
                                 "evidence_refs": route.get("evidence_refs", [])}, pkg)
            expected[selector] = value

    missing = [selector for selector in expected if selector not in selections]
    if missing:
        return envelope("unknown", "selection_missing",
                        {"missing": missing, "required": expected, "selected_routes": route_ids}, pkg)
    for selector, value in expected.items():
        if selections[selector] != value:
            return envelope("conflict", "selection_mismatch",
                            {"selector": selector, "conflict_selectors": [selector],
                             "expected": value, "actual": selections[selector],
                             "selected_routes": route_ids}, pkg)

    package = core.get("scope", {}).get("package")
    pins = {}
    for route in routes:
        bond = None
        for item in core.get("pad_bonds", []):
            if item.get("pad") == route.get("pad") and item.get("package") == package:
                bond = item
                break
        pins[route.get("signal")] = bond.get("position") if bond else None
    gaps = ["package_bonding_unknown"] if any(value is None for value in pins.values()) else []
    evidence = sorted({ref for route in routes for ref in route.get("evidence_refs", [])})
    return envelope("known", None, {"pads": pads, "package_pins": pins, "required_selections": expected,
                                    "selected_routes": route_ids, "conflict_selectors": [],
                                    "evidence_refs": evidence, "gaps": gaps, "board_usable": "unknown",
                                    "scope_id": core.get("scope", {}).get("scope_id")}, pkg)


SYSTEM_REQUIRED = (
    "scope", "clock", "reset", "power", "gates", "routes", "pads", "pad_bonds",
    "irqs", "exti", "dma", "aliases", "gaps",
)
PERIPHERAL_REQUIRED = (
    "class", "instance", "instances", "count", "resources", "parameter_sets",
    "encodings", "access_paths", "sdk_bindings", "gaps",
)


def _missing(errors, section_id, field):
    errors.append({"reason": "missing_field", "section": section_id, "field": field})


def _check_resource_refs(errors, section_id, refs, system, source="resources"):
    if not isinstance(refs, dict):
        errors.append({"reason": "invalid_field_type", "section": section_id,
                       "field": source, "expected": "object"})
        return
    scalar = (
        ("clock_node", system.get("clock", {}).get("nodes", [])),
        ("clock_gate", system.get("gates", [])),
        ("irq", system.get("irqs", [])),
    )
    for key, collection in scalar:
        value = refs.get(key)
        if value is None:
            continue
        if not isinstance(value, str):
            errors.append({"reason": "invalid_field_type", "section": section_id,
                           "field": f"{source}.{key}", "expected": "string"})
        elif not find(collection, "id", value):
            errors.append({"reason": "dangling_reference", "section": section_id,
                           "ref": value, "field": f"{source}.{key}"})
    lists = (
        ("routes", system.get("routes", [])),
        ("dma_requests", system.get("dma", {}).get("requests", [])),
    )
    for key, collection in lists:
        values = refs.get(key)
        if values is None:
            continue
        if not isinstance(values, list):
            errors.append({"reason": "invalid_field_type", "section": section_id,
                           "field": f"{source}.{key}", "expected": "array"})
            continue
        for value in values:
            if not isinstance(value, str) or not find(collection, "id", value):
                errors.append({"reason": "dangling_reference", "section": section_id,
                               "ref": value, "field": f"{source}.{key}"})


def _validate_deep_structure(pkg: dict, errors: list) -> None:
    manifest = pkg["manifest"]
    system = pkg["system"]["core"]
    for field in SYSTEM_REQUIRED:
        if field not in system:
            _missing(errors, "system", field)
    for field in ("clock", "reset", "power", "dma"):
        if field in system and not isinstance(system[field], dict):
            errors.append({"reason": "invalid_field_type", "section": "system",
                           "field": field, "expected": "object"})
    for field in ("gates", "routes", "pads", "pad_bonds", "irqs", "exti", "aliases", "gaps"):
        if field in system and not isinstance(system[field], list):
            errors.append({"reason": "invalid_field_type", "section": "system",
                           "field": field, "expected": "array"})
    for parent, fields in (
        ("clock", ("nodes", "edges")),
        ("reset", ("sources", "gaps")),
        ("power", ("domains", "monitors", "modes", "gaps")),
        ("dma", ("controllers", "requests", "bindings")),
    ):
        value = system.get(parent)
        if isinstance(value, dict):
            for field in fields:
                if field not in value:
                    _missing(errors, "system", f"{parent}.{field}")

    seen_classes = {}
    seen_param_ids = {}
    for section_id, section in pkg["sections"].items():
        if section_id == "system":
            continue
        meta = section["meta"]
        core = section["core"]
        peripheral = core.get("peripheral")
        if meta.get("kind") != "peripheral":
            errors.append({"reason": "invalid_section_kind", "section": section_id,
                           "kind": meta.get("kind")})
        if not isinstance(peripheral, dict):
            _missing(errors, section_id, "peripheral")
            continue
        for field in PERIPHERAL_REQUIRED:
            if field not in peripheral:
                _missing(errors, section_id, field)
        cls = peripheral.get("class")
        if isinstance(cls, str):
            if section_id != f"peripherals/{cls}":
                errors.append({"reason": "section_class_mismatch", "section": section_id,
                               "class": cls})
            if cls in seen_classes:
                errors.append({"reason": "duplicate_class_section", "class": cls,
                               "sections": [seen_classes[cls], section_id]})
            else:
                seen_classes[cls] = section_id
        instances = peripheral.get("instances")
        if not isinstance(instances, list) or not instances:
            errors.append({"reason": "invalid_field_type", "section": section_id,
                           "field": "instances", "expected": "non-empty array"})
            continue
        if len(instances) != len(set(instances)):
            errors.append({"reason": "duplicate_instance", "section": section_id})
        if peripheral.get("instance") != instances[0]:
            errors.append({"reason": "instance_head_mismatch", "section": section_id})
        if peripheral.get("count") != len(instances):
            errors.append({"reason": "instance_count_mismatch", "section": section_id,
                           "count": peripheral.get("count"), "instances": len(instances)})
        if meta.get("counts", {}).get("peripheral") != len(instances):
            errors.append({"reason": "section_count_mismatch", "section": section_id,
                           "count": meta.get("counts", {}).get("peripheral"),
                           "instances": len(instances)})

        resources = peripheral.get("resources")
        if not isinstance(resources, dict):
            errors.append({"reason": "invalid_field_type", "section": section_id,
                           "field": "resources", "expected": "object"})
            resources = {}
        for instance in instances:
            if instance not in resources:
                errors.append({"reason": "missing_resource_instance", "section": section_id,
                               "instance": instance})
        for instance in sorted(set(resources) - set(instances)):
            errors.append({"reason": "extra_resource_instance", "section": section_id,
                           "instance": instance})
        for instance in instances:
            if instance in resources:
                _check_resource_refs(errors, section_id, resources[instance], system,
                                     f"resources.{instance}")

        legacy = peripheral.get("resource_refs")
        if legacy is not None:
            if not isinstance(legacy, dict):
                errors.append({"reason": "invalid_field_type", "section": section_id,
                               "field": "resource_refs", "expected": "object"})
            elif len(instances) > 1:
                if legacy:
                    errors.append({"reason": "legacy_resource_refs_on_multi_instance",
                                   "section": section_id})
            elif legacy != resources.get(instances[0], {}):
                errors.append({"reason": "resource_refs_mismatch", "section": section_id})
                _check_resource_refs(errors, section_id, legacy, system, "resource_refs")

        gaps = peripheral.get("gaps")
        if not isinstance(gaps, list):
            errors.append({"reason": "invalid_field_type", "section": section_id,
                           "field": "gaps", "expected": "array"})
            gaps = []
        sets = peripheral.get("parameter_sets")
        if not isinstance(sets, list):
            errors.append({"reason": "invalid_field_type", "section": section_id,
                           "field": "parameter_sets", "expected": "array"})
            sets = []
        if not sets and not gaps:
            errors.append({"reason": "empty_without_gap", "section": section_id,
                           "field": "parameter_sets"})
        if resources and all(not value for value in resources.values()) and not gaps:
            errors.append({"reason": "empty_without_gap", "section": section_id,
                           "field": "resources"})
        for key in ("encodings", "parameters"):
            if key in peripheral and not isinstance(peripheral[key], dict):
                errors.append({"reason": "invalid_field_type", "section": section_id,
                               "field": key, "expected": "object"})
        for key in ("access_paths", "sdk_bindings"):
            if key in peripheral and not isinstance(peripheral[key], list):
                errors.append({"reason": "invalid_field_type", "section": section_id,
                               "field": key, "expected": "array"})
        for item in sets:
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                errors.append({"reason": "invalid_parameter_set", "section": section_id})
                continue
            if item["id"] in seen_param_ids:
                errors.append({"reason": "duplicate_parameter_set", "section": section_id,
                               "id": item["id"], "other": seen_param_ids[item["id"]]})
            else:
                seen_param_ids[item["id"]] = section_id
            kind = item.get("kind")
            if kind not in ("formula", "encoding"):
                errors.append({"reason": "invalid_parameter_kind", "section": section_id,
                               "id": item["id"], "kind": kind})
                continue
            if kind == "encoding":
                if not isinstance(item.get("register"), str) or not item["register"]:
                    errors.append({"reason": "missing_parameter_field", "section": section_id,
                                   "id": item["id"], "field": "register"})
                field = item.get("field")
                fields = item.get("fields")
                has_field = ((isinstance(field, str) and field)
                             or (isinstance(fields, list) and bool(fields)))
                if not has_field:
                    errors.append({"reason": "missing_parameter_field", "section": section_id,
                                   "id": item["id"], "field": "field/fields"})
                if not isinstance(item.get("options"), dict) or not item["options"]:
                    errors.append({"reason": "missing_parameter_field", "section": section_id,
                                   "id": item["id"], "field": "options"})
            else:
                if not isinstance(item.get("target"), dict) or not item["target"]:
                    errors.append({"reason": "missing_parameter_field", "section": section_id,
                                   "id": item["id"], "field": "target"})
                formula = item.get("formula_text")
                if not isinstance(formula, str) or not formula.strip():
                    errors.append({"reason": "missing_parameter_field", "section": section_id,
                                   "id": item["id"], "field": "formula_text"})
                if "fields" in item and not isinstance(item["fields"], list):
                    errors.append({"reason": "invalid_parameter_field", "section": section_id,
                                   "id": item["id"], "field": "fields"})

    pad_ids = {item.get("pad") for item in system.get("pads", []) if isinstance(item, dict)}
    bonds = system.get("pad_bonds", [])
    seen_positions = {}
    for bond in bonds:
        if not isinstance(bond, dict):
            errors.append({"reason": "invalid_pad_bond", "section": "system"})
            continue
        missing = [field for field in ("pad", "package", "position", "kind") if field not in bond]
        for field in missing:
            _missing(errors, "system", f"pad_bonds.{field}")
        if missing:
            continue
        if bond["pad"] not in pad_ids:
            errors.append({"reason": "dangling_pad", "section": "system",
                           "pad": bond["pad"]})
        position_key = (bond["package"], str(bond["position"]))
        if position_key in seen_positions:
            errors.append({"reason": "duplicate_pad_bond_position", "section": "system",
                           "package": bond["package"], "position": bond["position"],
                           "bond": bond.get("id"), "other": seen_positions[position_key]})
        else:
            seen_positions[position_key] = bond.get("id")

    dma = system.get("dma") if isinstance(system.get("dma"), dict) else {}
    controllers = {item.get("id") for item in dma.get("controllers", [])
                   if isinstance(item, dict)}
    requests = {item.get("id") for item in dma.get("requests", [])
                if isinstance(item, dict)}
    for binding in dma.get("bindings", []):
        if not isinstance(binding, dict):
            errors.append({"reason": "invalid_dma_binding", "section": "system"})
            continue
        request_ref = binding.get("request_ref")
        if request_ref not in requests:
            errors.append({"reason": "dangling_reference", "section": "system",
                           "ref": request_ref, "field": "dma.bindings.request_ref"})
        controller_ref = binding.get("controller_ref")
        if controller_ref is not None and controller_ref not in controllers:
            errors.append({"reason": "dangling_reference", "section": "system",
                           "ref": controller_ref, "field": "dma.bindings.controller_ref"})

    for route in system.get("routes", []):
        if not isinstance(route, dict):
            continue
        status = route.get("evidence_status")
        if status not in ("source_checked", "candidate"):
            errors.append({"reason": ("missing_route_evidence_status" if status is None
                                      else "invalid_route_evidence_status"),
                           "route": route.get("id"), "status": status})
        elif status == "candidate" and route.get("evidence_gap") != "route_evidence_pending":
            errors.append({"reason": "missing_route_evidence_gap", "route": route.get("id")})


def query_validate(pkg: dict) -> dict:
    errors = []
    manifest = pkg["manifest"]
    strict = is_deep_manifest(manifest)
    if strict and manifest.get("structure_profile") != DEEP_PROFILE:
        errors.append({"reason": "missing_structure_profile", "section": "manifest",
                       "version": manifest.get("package", {}).get("version")})
    section_files = {path for section in manifest["sections"] for path in section["files"]}
    file_paths = {entry["path"] for entry in manifest["files"]}
    for path in sorted(section_files - file_paths):
        errors.append({"reason": "section_file_missing", "file": path})
    system_scope = pkg["system"]["core"].get("scope", {}).get("scope_id")
    defined_scopes = {system_scope} if system_scope else set()
    if not system_scope:
        errors.append({"reason": "dangling_scope", "section": "system", "scope": None})
    for section_id, section in pkg["sections"].items():
        own_scope = section["core"].get("scope", {}).get("scope_id")
        if own_scope is not None and own_scope != system_scope:
            errors.append({"reason": "dangling_scope", "section": section_id, "scope": own_scope})
        scope_ref = section["core"].get("scope_ref")
        if scope_ref is not None and scope_ref not in defined_scopes:
            errors.append({"reason": "dangling_scope", "section": section_id, "scope": scope_ref})
        for scope in section["meta"].get("scope_refs", []):
            if scope not in defined_scopes:
                errors.append({"reason": "dangling_scope", "section": section_id, "scope": scope})
    evidence_ids = set(pkg["evidence"].get("evidence", {}))
    for section_id, section in pkg["sections"].items():
        refs = set(collect_evidence_refs(section["core"]) + collect_evidence_refs(section["dialect"]))
        for ref in sorted(refs):
            if ref not in evidence_ids:
                errors.append({"reason": "dangling_evidence", "section": section_id, "evidence": ref})
    seen_ids = set()
    for section_id, section in pkg["sections"].items():
        core = section["core"]
        for collection in ("gates", "routes", "irqs", "pads"):
            for item in core.get(collection, []):
                if item["id"] in seen_ids:
                    errors.append({"reason": "duplicate_id", "id": item["id"]})
                seen_ids.add(item["id"])
    system = pkg["system"]["core"]
    facts = system.get("scope", {}).get("facts", {}) or {}
    selectors = dict(pkg["system"]["dialect"].get("selectors", {}))
    for section in pkg["sections"].values():
        selectors.update(section["dialect"].get("selectors", {}))
    for route in system.get("routes", []):
        for selector in route.get("requires", {}):
            if selector not in selectors:
                errors.append({"reason": "dangling_selector", "route": route["id"], "selector": selector})
        if not find(system.get("pads", []), "pad", route.get("pad")):
            errors.append({"reason": "dangling_pad", "route": route["id"], "pad": route.get("pad")})
        for fact in sorted(route.get("when") or {}):
            if fact not in facts:
                errors.append({"reason": "dangling_fact", "route": route["id"], "fact": fact})
    for edge in system.get("clock", {}).get("edges", []):
        for endpoint in (edge.get("from"), edge.get("to")):
            if not find(system.get("clock", {}).get("nodes", []), "id", endpoint):
                errors.append({"reason": "dangling_clock_node", "edge": edge["id"], "node": endpoint})
        for fact in sorted(edge.get("when") or {}):
            if fact not in facts:
                errors.append({"reason": "dangling_fact", "edge": edge["id"], "fact": fact})
        child = find(system.get("clock", {}).get("nodes", []), "id", edge.get("to"))
        if child and child.get("kind") in ("divider", "multiplier"):
            ratio = edge.get("ratio")
            if isinstance(ratio, bool) or not isinstance(ratio, (int, float)) or ratio <= 0:
                errors.append({"reason": "missing_ratio", "edge": edge["id"]})
            elif child["kind"] == "multiplier" and ratio <= 1:
                errors.append({"reason": "invalid_ratio", "edge": edge["id"], "ratio": ratio})
    for section_id, section in pkg["sections"].items():
        if section["meta"].get("kind") != "peripheral":
            continue
        refs = section["core"].get("peripheral", {}).get("resource_refs", {})
        checks = [
            ("clock_node", system.get("clock", {}).get("nodes", [])),
            ("clock_gate", system.get("gates", [])),
            ("irq", system.get("irqs", [])),
        ]
        for key, collection in checks:
            if refs.get(key) and not find(collection, "id", refs[key]):
                errors.append({"reason": "dangling_reference", "section": section_id, "ref": refs[key]})
        for route_id in refs.get("routes", []):
            if not find(system.get("routes", []), "id", route_id):
                errors.append({"reason": "dangling_reference", "section": section_id, "ref": route_id})
        for request_id in refs.get("dma_requests", []):
            if not find(system.get("dma", {}).get("requests", []), "id", request_id):
                errors.append({"reason": "dangling_reference", "section": section_id, "ref": request_id})
    if strict:
        _validate_deep_structure(pkg, errors)
    return {"status": "ok" if not errors else "invalid", "errors": errors,
            "package": pkg_ref(pkg), "sections": [section["id"] for section in manifest["sections"]]}


UNKNOWN_REASONS = {
    "scope_not_covered", "instance_not_covered", "field_not_covered", "route_not_covered",
    "resources_not_covered",
    "sdk_version_not_covered", "selector_not_covered", "selection_missing", "role_missing",
    "fixed_fact_missing", "package_pin_missing", "board_mapping_missing",
    "route_evidence_pending", "clock_path_incomplete", "frequency_unknown",
    "pll_constraint_violated", "dma_request_unmapped", "section_not_covered",
    "package_unavailable", "package_corrupt", "package_incompatible",
    "verification_failed", "correction_stale",
}
CONFLICT_REASONS = {
    "selector_conflict", "selection_mismatch", "role_or_pad_conflict", "instance_conflict",
    "scope_mismatch", "fact_mismatch", "negative_conflict", "irq_shared_conflict",
    "dma_channel_conflict",
}
REASON_STATUS = {reason: "unknown" for reason in UNKNOWN_REASONS}
REASON_STATUS.update({reason: "conflict" for reason in CONFLICT_REASONS})
REASON_STATUS["negative_fact"] = "unsupported"


def target_uncovered(pkg: dict, arguments: dict) -> bool:
    scope = pkg["system"]["core"].get("scope", {})
    if arguments.get("scope") and arguments["scope"] != scope.get("scope_id"):
        return True
    target = arguments.get("target")
    if not isinstance(target, dict):
        return False
    parts = scope.get("part_numbers") or []
    sdks = scope.get("sdk_versions") or []
    if target.get("vendor") is not None and target["vendor"] != scope.get("vendor"):
        return True
    if target.get("family") is not None and target["family"] != scope.get("family"):
        return True
    if target.get("part") is not None and target["part"] not in parts:
        return True
    if target.get("package") is not None and target["package"] != scope.get("package"):
        return True
    if target.get("revision") is not None and target["revision"] != scope.get("revision"):
        return True
    if target.get("sdk_version") is not None and target["sdk_version"] not in sdks:
        return True
    return False


def check_target_echo(pkg: dict | None, arguments: dict, response: dict, errors: list) -> None:
    if "target" not in response:
        errors.append("joint: response must carry target (null allowed for a scope-only request)")
        return
    actual = response.get("target")
    request_target = arguments.get("target")
    if actual is None:
        if request_target is not None:
            errors.append("joint: response target must echo the request target")
        return
    if not isinstance(actual, dict):
        errors.append("joint: response target must be an object or null")
        return
    if request_target is not None:
        if not isinstance(request_target, dict):
            errors.append("joint: request target must be an object")
            return
        for key in ("vendor", "family"):
            if not request_target.get(key):
                errors.append(f"joint: request target missing {key}")
        for key, value in request_target.items():
            if actual.get(key) != value:
                errors.append(f"joint: response target.{key} does not echo the request")
    elif pkg is not None:
        expected = target_from_scope(pkg)
        for key, value in expected.items():
            if actual.get(key) != value:
                errors.append(f"joint: response target.{key} does not echo the resolved target")
    else:
        errors.append("joint: response target cannot be verified without --package; use null for a scope-only request")


def query_joint(request: dict, response: dict, pkg: dict | None = None) -> dict:
    errors = []
    if not isinstance(request, dict) or not isinstance(response, dict):
        return {"status": "invalid", "errors": ["joint: request and response must be objects"]}
    contract = request.get("contract")
    if contract == "mcu-kb-query/0.1":
        try:
            import jsonschema
        except ImportError:
            return {"status": "error", "errors": ["jsonschema_not_installed"]}
        schema = json.loads(DD01_SCHEMA.read_text(encoding="utf-8"))
        validator = jsonschema.Draft202012Validator(schema)
        errors += [f"{list(error.path)}: {error.message}" for error in validator.iter_errors(request)]
        errors += [f"response {list(error.path)}: {error.message}" for error in validator.iter_errors(response)]
    elif contract != "mcu-kb-query/0.2":
        errors.append("joint: unsupported request contract")

    raw_packages = request.get("packages")
    packages = raw_packages if isinstance(raw_packages, list) else []
    raw_arguments = request.get("arguments")
    arguments = raw_arguments if isinstance(raw_arguments, dict) else {}
    if raw_arguments is not None and not isinstance(raw_arguments, dict):
        errors.append("joint: request arguments must be an object")
    operation = request.get("operation")
    raw_data = response.get("data")
    data = raw_data if isinstance(raw_data, dict) else {}

    if contract == "mcu-kb-query/0.2":
        if len(packages) != 1:
            errors.append("joint: 0.2 request must fix exactly one package")
        if not isinstance(arguments, dict):
            errors.append("joint: 0.2 request arguments must be an object")
        if response.get("contract") != contract:
            errors.append("joint: response contract does not echo the request contract")
        requested = packages[0] if len(packages) == 1 and isinstance(packages[0], dict) else {}
        if pkg is not None:
            expected_ref = pkg_ref(pkg)
            if (requested.get("id") != expected_ref["id"]
                    or requested.get("version") != expected_ref["version"]):
                errors.append("joint: request package does not match the loaded package")
            if requested.get("content_fingerprint") != expected_ref["content_fingerprint"]:
                errors.append("joint: request fingerprint does not match the loaded package")
            echoed = response.get("package")
            if not isinstance(echoed, dict):
                errors.append("joint: response must echo the loaded package")
            elif (echoed.get("id") != expected_ref["id"]
                  or echoed.get("version") != expected_ref["version"]
                  or echoed.get("content_fingerprint") != expected_ref["content_fingerprint"]):
                errors.append("joint: response package does not echo the loaded package")
        else:
            echoed = response.get("package")
            if not isinstance(echoed, dict):
                errors.append("joint: response must echo the request package")
            elif (echoed.get("id") != requested.get("id")
                  or echoed.get("version") != requested.get("version")
                  or echoed.get("content_fingerprint") != requested.get("content_fingerprint")):
                errors.append("joint: response package does not echo the request package")

        status = response.get("status")
        reason = response.get("reason")
        if status == "known":
            if reason is not None:
                errors.append("joint: known response must carry reason=null")
        elif status in ("unknown", "conflict", "unsupported"):
            if reason not in REASON_STATUS:
                errors.append(f"joint: unknown reason code {reason!r}")
            elif REASON_STATUS[reason] != status:
                errors.append(f"joint: reason {reason} cannot carry status {status}")
        else:
            errors.append(f"joint: invalid status {status!r}")

        check_target_echo(pkg, arguments, response, errors)
        if pkg is not None:
            scope = pkg["system"]["core"].get("scope", {})
            scope_id = scope.get("scope_id")
            uncovered = target_uncovered(pkg, arguments)
            if uncovered:
                if status != "unknown" or reason != "scope_not_covered":
                    errors.append("joint: uncovered target must return unknown/scope_not_covered")
            else:
                if reason == "scope_not_covered":
                    errors.append("joint: covered target must not return scope_not_covered")
                if status == "known" and operation != "manifest":
                    if data.get("scope_id") != scope_id:
                        errors.append("joint: known response must carry the resolved data.scope_id")
                elif "scope_id" in data and data["scope_id"] != scope_id:
                    errors.append("joint: data.scope_id does not match the resolved scope")
        elif status == "known" and operation != "manifest":
            if not isinstance(data.get("scope_id"), str):
                errors.append("joint: known response missing data.scope_id")
            expected_scope = arguments.get("scope")
            if expected_scope is None:
                errors.append("joint: 0.2 known response requires --package or arguments.scope to verify the resolved scope")
            elif data.get("scope_id") != expected_scope:
                errors.append("joint: data.scope_id does not match the requested scope")
        return {"status": "ok" if not errors else "invalid", "errors": errors}

    if pkg is not None:
        expected_ref = pkg_ref(pkg)
        scope = pkg["system"]["core"].get("scope", {})
        expected_scope = scope.get("scope_id")
        requested = packages[0] if packages and isinstance(packages[0], dict) else {}
        if requested.get("id") != expected_ref["id"] or requested.get("version") != expected_ref["version"]:
            errors.append("joint: request package does not match the loaded package")
        if requested.get("content_fingerprint") != expected_ref["content_fingerprint"]:
            errors.append("joint: request fingerprint does not match the loaded package")
        echoed = response.get("package") or {}
        if echoed.get("id") != expected_ref["id"] or echoed.get("version") != expected_ref["version"]:
            errors.append("joint: response package does not echo the loaded package")
        if echoed.get("content_fingerprint") != expected_ref["content_fingerprint"]:
            errors.append("joint: response fingerprint does not match the loaded package")
        expected_unknown = target_uncovered(pkg, arguments)
        if expected_unknown:
            if response.get("status") != "unknown" or response.get("reason") != "scope_not_covered":
                errors.append("joint: uncovered target must return unknown/scope_not_covered")
        elif operation in ("fields", "routes", "assess") and response.get("status") == "known":
            if data.get("scope_id") != expected_scope:
                errors.append("joint: known record response must carry the resolved data.scope_id")
    else:
        if operation in ("fields", "routes", "assess") and response.get("status") == "known":
            if not isinstance(data.get("scope_id"), str):
                errors.append("joint: known record response missing data.scope_id")
        if packages and response.get("package"):
            requested = packages[0]
            echoed = response["package"]
            if requested.get("id") != echoed.get("id") or requested.get("version") != echoed.get("version"):
                errors.append("joint: response package does not echo the request package")
    return {"status": "ok" if not errors else "invalid", "errors": errors}


def add_query_args(parser):
    parser.add_argument("--vendor")
    parser.add_argument("--family")
    parser.add_argument("--part")
    parser.add_argument("--package-name", dest="package_name")
    parser.add_argument("--package-ref")


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    def package_arg(command):
        command.add_argument("package", type=Path)
        add_query_args(command)

    manifest = sub.add_parser("manifest")
    package_arg(manifest)

    resources = sub.add_parser("resources")
    package_arg(resources)
    resources.add_argument("instance")

    clock = sub.add_parser("clock_path")
    package_arg(clock)
    clock.add_argument("--to", required=True)
    clock.add_argument("--select", action="append", default=[])

    pinout = sub.add_parser("pinout")
    package_arg(pinout)
    pinout.add_argument("--pad")

    assess = sub.add_parser("assess")
    package_arg(assess)
    assess.add_argument("--routes", action="append", default=[])
    assess.add_argument("--select", action="append", default=[])
    assess.add_argument("--roles", default="tx,rx")

    validate = sub.add_parser("validate")
    package_arg(validate)

    joint = sub.add_parser("joint")
    joint.add_argument("request", type=Path)
    joint.add_argument("response", type=Path)
    joint.add_argument("--package", type=Path)

    args = parser.parse_args(argv)

    def selections(values):
        result = {}
        for assignment in values:
            key, _, value = assignment.partition("=")
            if not key or not value:
                raise SystemExit(f"bad --select {assignment}; expected REF=VALUE")
            result[key] = int(value, 0)
        return result

    pkg = None
    try:
        if args.command == "joint":
            pkg = load_pkg(args.package) if args.package else None
            result = query_joint(json.loads(args.request.read_text(encoding="utf-8")),
                                 json.loads(args.response.read_text(encoding="utf-8")), pkg)
        else:
            pkg = load_pkg(args.package)
            pkg["query_target"] = requested_target(pkg, args)
            check_binding(pkg, args)
            if args.command == "manifest":
                result = {"status": "known", "package": pkg_ref(pkg), "target": pkg["query_target"],
                          "sections": pkg["manifest"]["sections"], "counts": pkg["manifest"].get("counts")}
            elif args.command == "resources":
                result = query_resources(pkg, args.instance)
            elif args.command == "clock_path":
                result = query_clock_path(pkg, args.to, selections(args.select))
            elif args.command == "pinout":
                result = query_pinout(pkg, args.pad)
            elif args.command == "assess":
                routes = [item for group in args.routes for item in group.split(",") if item]
                roles = tuple(role for role in args.roles.split(",") if role)
                result = query_assess(pkg, routes, selections(args.select), roles)
            else:
                result = query_validate(pkg)
    except QueryError as error:
        if args.command == "validate":
            result = {"status": "invalid", "reason": error.reason,
                      "errors": [{"reason": error.reason, "detail": error.detail}],
                      "package": pkg_ref(pkg) if pkg is not None else None}
        elif args.command == "joint":
            result = {"status": "invalid", "errors": [f"joint: {error.reason}: {error.detail}"]}
        elif pkg is not None:
            result = envelope("unknown", error.reason, {"detail": error.detail}, pkg)
        else:
            result = {"status": "unknown", "reason": error.reason, "detail": error.detail,
                      "meaning": MEANING["unknown"]}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("status") in ("known", "ok") else 1


if __name__ == "__main__":
    sys.exit(main())
