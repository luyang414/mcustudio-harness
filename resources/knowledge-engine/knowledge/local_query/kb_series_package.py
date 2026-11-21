"""Read and bind a unified series package for the fixed local query entry."""
from __future__ import annotations

from contextlib import contextmanager
from copy import deepcopy
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile

import kbq_assessment as engine
from kbq import QueryError

FORMAT = "mcu-kb/0.4"
PROFILE = "mcu-kb-series/0.4"
HEX = re.compile(r"[0-9a-f]{64}")
DEPENDENCY_KEY = ("kind", "id", "version")
SOURCE_FIELDS = ("kind", "title", "publisher", "version", "fingerprint", "license")
KINDS = {"system", "peripheral", "documents", "sdk", "templates", "assessment"}
COMMON_FILES = {"evidence.json", "coverage.json", "NOTICE.md"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def object_fields(value, required, optional=()):
    require(isinstance(value, dict) and set(required) <= value.keys() <= set(required) | set(optional),
            f"unexpected fields, expected {', '.join(required)}")


def utf16(value):
    return value.encode("utf-16-be")


def checked_sort(values, key, label):
    require(isinstance(values, list), f"{label} must be an array")
    result = sorted(values, key=key)
    keys = [key(item) for item in result]
    require(len(set(keys)) == len(keys), f"duplicate {label}")
    return result


def fields_key(value, fields):
    return tuple(utf16(value[field]) for field in fields)


def check_json(value):
    if isinstance(value, str):
        utf16(value)
    elif isinstance(value, list):
        for item in value:
            check_json(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            utf16(key)
            check_json(item)
    elif type(value) is int:
        require(abs(value) <= 9007199254740991, "manifest integer exceeds JCS safe range")
    elif isinstance(value, float):
        raise ValueError("manifest numbers must be integers")


def jcs_order(value):
    if isinstance(value, dict):
        return {key: jcs_order(value[key]) for key in sorted(value, key=utf16)}
    if isinstance(value, list):
        return [jcs_order(item) for item in value]
    return value


def fingerprint(value):
    raw = json.dumps(jcs_order(value), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def normalize_manifest(manifest):
    value = deepcopy(manifest)
    check_json(value)
    object_fields(value, ("package", "format_version", "structure_profile", "query_contract",
                          "content_fingerprint", "files", "sections", "assets", "inputs",
                          "dependencies", "distribution", "notice"))
    object_fields(value["package"], ("id", "version", "vendor", "series"))
    require(all(isinstance(item, str) and item for item in value["package"].values()),
            "invalid package identity")
    for name, fields in (("files", ("path",)), ("sections", ("id",)), ("assets", ("id", "version")),
                         ("inputs", ("source_id",)), ("dependencies", DEPENDENCY_KEY)):
        value[name] = checked_sort(value[name], lambda item: fields_key(item, fields), name)
    for row in value["files"]:
        object_fields(row, ("path", "sha256", "bytes"))
        require(HEX.fullmatch(row["sha256"]) and type(row["bytes"]) is int and row["bytes"] >= 0,
                f"invalid file table entry: {row['path']}")
    for name, fields, set_fields, optional in (
        ("sections", ("id", "kind", "schema", "coverage"), ("files", "scope_refs", "source_refs"), ()),
        ("assets", ("id", "kind", "version", "dependency_refs", "content_fingerprint"),
         ("sections", "files", "scope_refs", "source_refs"), ()),
        ("inputs", ("source_id", *SOURCE_FIELDS, "distribution"), (), ("aliases",)),
        ("dependencies", (*DEPENDENCY_KEY, "content_fingerprint"), ("used_by",), ()),
    ):
        for row in value[name]:
            object_fields(row, (*fields, *set_fields), optional)
            for field in set_fields + tuple(key for key in optional if key in row):
                row[field] = checked_sort(row[field], utf16, f"{name}.{field}")
    for row in value["assets"]:
        for ref in row["dependency_refs"]:
            object_fields(ref, DEPENDENCY_KEY)
        row["dependency_refs"] = checked_sort(
            row["dependency_refs"], lambda ref: fields_key(ref, DEPENDENCY_KEY), "asset dependency refs")
    return value


def package_path(path):
    parts = path.split("/")
    for part in parts:
        stem = part.partition(".")[0].rstrip(" ").upper()
        require(part and part not in (".", "..") and not part.endswith((".", " "))
                and not re.search(r'[<>:"\\|?*\x00-\x1f\x7f]', part)
                and not re.fullmatch(r"CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]", stem),
                f"invalid package path: {path}")
    return parts


def plain_path(path, *, directory):
    info = path.lstat()
    expected = stat.S_ISDIR if directory else stat.S_ISREG
    require(expected(info.st_mode)
            and not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT,
            f"package entry must be a plain {'directory' if directory else 'file'}: {path}")


def package_inventory(root):
    files, seen = set(), {}
    pending = [root]
    while pending:
        directory = pending.pop()
        plain_path(directory, directory=True)
        for item in directory.iterdir():
            path = item.relative_to(root).as_posix()
            package_path(path)
            for alias in {path.casefold(), path.upper()}:
                require(alias not in seen, f"package path alias: {path} and {seen.get(alias)}")
                seen[alias] = path
            if item.is_dir():
                pending.append(item)
            else:
                plain_path(item, directory=False)
                files.add(path)
    return files


def dependency_key(ref):
    return tuple(ref[key] for key in DEPENDENCY_KEY)


def evidence_locator(locator):
    if isinstance(locator, str):
        # Older evidence can keep a verbatim anchor during migration.
        require(bool(locator), "empty evidence locator")
        return locator
    if locator["kind"] == "legacy":
        return locator["text"]
    if locator["kind"] == "pdf":
        start, end = locator["page_start"], locator["page_end"]
        require(type(start) is int and type(end) is int and 1 <= start <= end,
                "invalid PDF evidence page range")
        text = f"PDF p. {start}" if start == end else f"PDF pp. {start}–{end}"
        extras = {key: value for key, value in locator.items() if key not in ("kind", "page_start", "page_end")}
    elif locator["kind"] == "sdk":
        path, start, end = locator["path"], locator["line_start"], locator["line_end"]
        package_path(path)
        require(type(start) is int and type(end) is int and 1 <= start <= end
                and HEX.fullmatch(locator["file_sha256"]), "invalid SDK evidence range or digest")
        text = f"{path}:{start}-{end}"
        extras = {"symbol": locator["symbol"]} if "symbol" in locator else {}
    else:
        raise ValueError(f"unsupported evidence locator: {locator['kind']}")
    if extras:
        text += " " + json.dumps(extras, ensure_ascii=False, sort_keys=True)
    return text


def project_record(row, evidence, *, bond=False):
    record = dict(row)
    for key in ("gap_refs", "reset_value", "reserved_values", "access"):
        record.pop(key, None)
    if "evidence_refs" in record:
        refs = record["evidence_refs"]
        checked = [ref for ref in refs if evidence[ref]["review"] == "source_checked"]
        review = record.get("review_status")
        if review in (None, "source_checked") and checked:
            record["evidence_refs"] = checked
        elif review == "source_checked":
            record["review_status"] = "candidate"
        elif bond and review is not None and checked == refs:
            raise ValueError(f"inconsistent evidence review: {record['id']}")
    if bond:
        for key in ("review_status", "scope_ref", "native_name"):
            record.pop(key, None)
    elif record.get("review_status") == "imported":
        record["review_status"] = "candidate"
    return record


def project_clock(system, nodes, edges, inputs):
    if not edges or not any("transform" in edge for edge in edges):
        system.update(clock_nodes=nodes, clock_edges=edges)
        return
    selected = (inputs or {}).get("path_selections", {})
    node_index = {}
    for raw in nodes:
        node = {key: value for key, value in raw.items() if key not in
                ("frequency_table", "input_key", "nominal_hz", "limits", "required_hz")}
        if node["kind"] == "derived":
            node["kind"] = "consumer"
        if raw.get("frequency_table"):
            table = raw["frequency_table"]
            if table["selector_ref"] in selected:
                frequency = table["values"].get(str(selected[table["selector_ref"]]))
                if type(frequency) is int and frequency > 0:
                    node["frequency_hz"] = frequency
        node_index[node["id"]] = node

    active_targets = {row["to"] for row in edges if row.get("path_kind") == "active"
                      and row.get("selector_ref") in selected}
    configured = {row["to"]: row["from"] for row in edges if row.get("path_kind") == "configured"
                  and row.get("selector_ref") in selected and row["value"] == selected[row["selector_ref"]]}
    disagree = {row["to"] for row in edges if row.get("path_kind") == "active"
                and row.get("selector_ref") in selected and row["value"] == selected[row["selector_ref"]]
                and row["to"] in configured and configured[row["to"]] != row["from"]}
    projected_edges = []
    for raw in edges:
        edge = {key: value for key, value in raw.items() if key not in ("transform", "path_kind")}
        edge["when"] = {key: value for key, value in edge["when"].items() if key not in selected}
        if any(key in selected and selected[key] != value for key, value in raw["when"].items()):
            continue
        path_kind = raw.get("path_kind")
        if (path_kind and edge["to"] not in disagree
                and (path_kind == "active") != (edge["to"] in active_targets)):
            continue
        transform = raw.get("transform", {"kind": "identity"})
        if transform["kind"] == "ratio_table":
            selector = transform["selector_ref"]
            encoding = selected.get(selector)
            ratio = transform["values"].get(str(encoding))
            if ratio is None:
                continue
        elif transform["kind"] == "ratio":
            ratio = transform
        elif transform["kind"] == "identity":
            ratio = {"numerator": 1, "denominator": 1}
        else:
            raise ValueError(f"invalid clock transform: {edge['id']}")
        require(type(ratio["numerator"]) is int and type(ratio["denominator"]) is int
                and ratio["numerator"] > 0 and ratio["denominator"] > 0, "invalid clock ratio")
        fraction = Fraction(ratio["numerator"], ratio["denominator"])
        if fraction != 1:
            if fraction.numerator != 1 and fraction.denominator != 1:
                continue  # Outside the frozen evaluator's representable clock transforms.
            kind = "divider" if fraction.numerator == 1 else "multiplier"
            edge["ratio"] = {"num": max(fraction.numerator, fraction.denominator), "den": 1}
            node_index[edge["to"]]["kind"] = kind
        else:
            edge["ratio"] = {"num": 1, "den": 1}
        projected_edges.append(edge)
    system.update(clock_nodes=list(node_index.values()), clock_edges=projected_edges)


def clock_limits_allow(check, system, raw_nodes, inputs):
    if check["outcome"] != "pass":
        return True
    detail = check["details"]
    nodes = engine.indexed(system["clock_nodes"])
    edges = engine.indexed(system["clock_edges"])
    raw = engine.indexed(raw_nodes)
    source = detail["path"][0]
    frequency = Fraction(nodes[source].get("frequency_hz") or
                         inputs["source_inputs"][source]["nominal_frequency_hz"])
    upstream = [None, *[edges[ref] for ref in detail["edges"]]]
    for ident, edge in zip(detail["path"], upstream, strict=True):
        kind = nodes[ident]["kind"]
        if edge and kind == "divider":
            frequency /= edge["ratio"]["num"]
        elif edge and kind == "multiplier":
            frequency *= edge["ratio"]["num"]
        record = raw[ident]
        if "required_hz" in record and frequency not in record["required_hz"]:
            return False
        for limit in record.get("limits", []):
            if not set(limit) <= {"min_hz", "max_hz"}:
                return False
            if frequency < limit.get("min_hz", frequency) or frequency > limit.get("max_hz", frequency):
                return False
    return True


class SeriesPackage:
    def __init__(self, directory, release, clock_inputs):
        root = Path(os.path.abspath(directory))
        if not (root / "manifest.json").is_file():
            raise QueryError("package_unavailable", "series package manifest is missing")
        plain_path(root, directory=True)
        require(root.resolve(strict=True) == root, "series package path traverses a link")
        plain_path(root / "manifest.json", directory=False)
        self.root = root
        self.manifest = manifest = normalize_manifest(engine.read_json(root / "manifest.json"))
        for key, expected in (("format_version", FORMAT), ("structure_profile", PROFILE),
                              ("query_contract", engine.CONTRACT)):
            if manifest[key] != expected or release[key] != expected:
                raise QueryError("package_incompatible", f"unsupported series {key}: {manifest[key]}")
        require(manifest["distribution"] in ("local_only", "distributable"), "series distribution disallows use")
        require(manifest["notice"] == "NOTICE.md", "series notice path must be NOTICE.md")
        require(manifest["content_fingerprint"] == fingerprint(engine.asset_content(manifest)),
                "full manifest fingerprint mismatch")
        require(engine.pkg_ref({"manifest": manifest}) == release["package"],
                "full package identity does not match release.package")
        self.files = engine.indexed(manifest["files"], "path")
        require(COMMON_FILES <= self.files.keys(), "series package is missing common files")
        require(package_inventory(root) == self.files.keys() | {"manifest.json"}
                and "manifest.json" not in self.files, "series package file inventory mismatch")
        for path in self.files:
            self.verified_bytes(path, retain=False)
        self.sections = engine.indexed(manifest["sections"])
        self.sources = engine.indexed(manifest["inputs"], "source_id")
        self.dependencies = {dependency_key(row): row for row in manifest["dependencies"]}
        self.assets = {(row["id"], row["version"]): row for row in manifest["assets"]}
        self.validate_descriptors()
        self.release = release
        self.clock_inputs = clock_inputs
        self.hardware = self.load_hardware()

    def verified_bytes(self, path, *, retain=True):
        entry = self.files[path]
        file = self.root / path
        require(file.resolve(strict=True).is_relative_to(self.root), f"file leaves series package: {path}")
        plain_path(file, directory=False)
        with file.open("rb") as stream:
            require(os.fstat(stream.fileno()).st_size == entry["bytes"], f"file length mismatch: {path}")
            if retain:
                raw = stream.read()
                digest = hashlib.sha256(raw).hexdigest()
            else:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
        require(digest == entry["sha256"], f"file digest mismatch: {path}")
        if retain:
            require(len(raw) == entry["bytes"], f"file length mismatch: {path}")
            return raw

    def read_json(self, path):
        return engine.parse_json(self.verified_bytes(path))

    def validate_descriptors(self):
        for row in self.sources.values():
            require(all(isinstance(row[key], str) and row[key] for key in SOURCE_FIELDS),
                    f"invalid source: {row['source_id']}")
            require(re.fullmatch(r"(?:sha256|sha256-tree-v1):[0-9a-f]{64}", row["fingerprint"]),
                    f"invalid source fingerprint: {row['source_id']}")
            require(row["distribution"] in ("allowed_with_notice", "local_only", "not_reviewed", "unknown")
                    and (self.manifest["distribution"] == "local_only"
                         or row["distribution"] == "allowed_with_notice"),
                    f"source distribution disallows use: {row['source_id']}")
        for row in self.sections.values():
            require(row["kind"] in KINDS and row["coverage"] in ("complete", "partial"),
                    f"invalid section kind or coverage: {row['id']}")
            require(isinstance(row["schema"], str) and row["schema"] and row["files"],
                    f"missing section schema or files: {row['id']}")
            engine.require_keys(row["files"], self.files, row["id"])
            engine.require_keys(row["source_refs"], self.sources, row["id"])
        for row in self.dependencies.values():
            engine.require_keys(row["used_by"], self.sections, row["id"])
            require(re.fullmatch(r"sha256:[0-9a-f]{64}", row["content_fingerprint"]),
                    f"invalid dependency fingerprint: {row['id']}")
        for row in self.assets.values():
            identity = row["id"]
            require(row["sections"] and row["files"] and row["scope_refs"],
                    f"missing asset sections, files or scopes: {identity}")
            engine.require_keys(row["sections"], self.sections, identity)
            engine.require_keys(row["files"], self.files, identity)
            engine.require_keys(row["source_refs"], self.sources, identity)
            require(set(row["files"]) <= COMMON_FILES | {
                path for section in row["sections"] for path in self.sections[section]["files"]
            }, f"asset files are outside its sections: {identity}")
            dependencies = [self.dependencies[dependency_key(ref)] for ref in row["dependency_refs"]]
            require(all(set(dep["used_by"]) & set(row["sections"]) for dep in dependencies),
                    f"asset dependency is outside its sections: {identity}")
            expanded = engine.asset_content(row)
            expanded["files"] = [self.files[path] for path in row["files"]]
            expanded["source_refs"] = [
                {key: self.sources[ref][key] for key in ("source_id", "kind", "version", "fingerprint")}
                for ref in row["source_refs"]
            ]
            expanded["dependency_refs"] = [
                {key: ref[key] for key in (*DEPENDENCY_KEY, "content_fingerprint")} for ref in dependencies
            ]
            require(row["content_fingerprint"] == fingerprint(expanded), f"asset fingerprint mismatch: {identity}")

    def load_hardware(self):
        hardware = [row for row in self.assets.values() if row["kind"] == "hardware"]
        require(len(hardware) == 1, "series package needs exactly one hardware asset")
        asset = hardware[0]
        system_sections = [row for row in self.sections.values() if row["kind"] == "system"]
        require(len(system_sections) == 1 and system_sections[0]["id"] in asset["sections"],
                "hardware asset needs the system section")
        require({"system/core.json", "system/dialect.json"} <= set(system_sections[0]["files"]),
                "system section lacks core or dialect")
        require(all(set(self.sections[name]["files"]) - COMMON_FILES <= set(asset["files"])
                    for name in asset["sections"] if self.sections[name]["kind"] in ("system", "peripheral")),
                "hardware asset does not pin domain section files")
        require("evidence.json" in asset["files"], "hardware asset does not pin evidence.json")

        raw_system = self.read_json("system/core.json")
        self.dma = raw_system.get("dma", {})
        peripherals = {}
        for section_id in asset["sections"]:
            section = self.sections[section_id]
            if section["kind"] != "peripheral":
                continue
            prefix = section_id if section_id.startswith("peripherals/") else f"peripherals/{section_id}"
            core = f"{prefix}/core.json"
            require({core, f"{prefix}/dialect.json"} <= set(section["files"]),
                    f"peripheral section lacks core or dialect: {section_id}")
            peripheral = self.read_json(core)
            kind = prefix.removeprefix("peripherals/")
            require(peripheral["class"] == kind, f"mismatched peripheral class: {section_id}")
            if kind in ("usart", "adc"):
                peripherals[kind] = peripheral

        legacy_sources = {ref: {"id": ref, **{key: row[key] for key in SOURCE_FIELDS}}
                          for ref, row in self.sources.items()}
        evidence_document = self.read_json("evidence.json")
        object_fields(evidence_document, ("evidence",))
        evidence = evidence_document["evidence"]
        for key, row in evidence.items():
            require(row["id"] == key and row["source_ref"] in legacy_sources, f"invalid evidence reference: {key}")
        legacy_evidence = {"sources": legacy_sources, "evidence": {
            ref: dict(row, locator=evidence_locator(row["locator"]),
                      review="candidate" if row["review"] == "imported" else row["review"])
            for ref, row in evidence.items()
        }}
        system = {key: value for key, value in raw_system.items() if key not in ("resets", "nvic_capabilities", "dma")}
        for name, rows in system.items():
            if isinstance(rows, list):
                # The frozen pin response has no representation for named supply bonds.
                system[name] = [project_record(row, evidence, bond=name == "pad_bonds") for row in rows
                                if name != "pad_bonds" or row["kind"] not in ("power", "ground")]
        for raw, route in zip(raw_system["routes"], system["routes"], strict=True):
            if route["review_status"] == "candidate":
                route.setdefault("evidence_gap", next(iter(raw.get("gap_refs", [])), "route_evidence_pending"))
        known_bases = {row["id"] for row in system["instances"] if "base_address" in row}
        unaddressed = {row["id"] for row in system["registers"] if row["instance_ref"] not in known_bases}
        system["registers"] = [row for row in system["registers"] if row["id"] not in unaddressed]
        unresolved_fields = {row["id"] for row in system["register_fields"]
                             if row["width"] is None or row["register_ref"] in unaddressed}
        system["register_fields"] = [row for row in system["register_fields"] if row["id"] not in unresolved_fields]
        system["selectors"] = [row for row in system["selectors"] if row["field_ref"] not in unresolved_fields]
        unresolved_gates = {row["id"] for row in system["clock_gates"] if row["field_ref"] in unresolved_fields}
        system["clock_gates"] = [row for row in system["clock_gates"] if row["id"] not in unresolved_gates]
        system.setdefault("gaps", [])
        self.raw_clock_nodes = system["clock_nodes"]
        project_clock(system, self.raw_clock_nodes, system["clock_edges"], self.clock_inputs)
        for kind, peripheral in peripherals.items():
            peripheral = {key: value for key, value in peripheral.items() if key != "gap_refs"}
            for name, rows in peripheral.items():
                if isinstance(rows, list):
                    peripheral[name] = [project_record(row, evidence) for row in rows]
            peripheral.setdefault("gaps", [])
            peripheral["resources"] = {
                key: {field: value for field, value in row.items()
                      if field != "reset_ref" and (field != "clock_gate" or value not in unresolved_gates)}
                for key, row in peripheral["resources"].items()
            }
            peripherals[kind] = peripheral
        selected_instances = {row["id"] for peripheral in peripherals.values() for row in peripheral["instances"]}
        if "dma" in raw_system:
            directions = {"peripheral_to_memory": "rx", "memory_to_peripheral": "tx"}
            system["dma_requests"] = [
                dict(project_record({key: value for key, value in row.items() if key != "native_name"}, evidence),
                     direction=directions[row["direction"]])
                for row in raw_system["dma"]["requests"]
                if row["instance_ref"] in selected_instances and row["direction"] in directions
            ]
        selectors = engine.indexed(system["selectors"])
        system["routes"] = [
            row for row in system["routes"]
            if (row["instance"] in selected_instances or row["review_status"] == "source_checked"
                or all(key in selectors and value in selectors[key]["allowed_values"]
                       for key, value in row["requires"].items()))
        ]
        engine.validate_shape(legacy_evidence, "EvidenceIndex", hardware=True)
        engine.validate_shape(system, "SystemSection", hardware=True)
        for peripheral in peripherals.values():
            engine.validate_shape(peripheral, "PeripheralSection", hardware=True)
        scopes = engine.validate_hardware(system, peripherals, legacy_evidence["evidence"])
        for row in [*self.sections.values(), *self.assets.values()]:
            engine.require_keys(row["scope_refs"], scopes, row["id"])
        self.validate_coverage(scopes, evidence)
        return {"manifest": self.manifest, "evidence": legacy_evidence}, system, peripherals, scopes

    def validate_coverage(self, scopes, evidence):
        coverage = self.read_json("coverage.json")
        object_fields(coverage, ("records", "gaps"))
        gaps = engine.indexed(coverage["gaps"])
        for row in gaps.values():
            engine.require_keys([row["scope_ref"]], scopes, row["id"])
            engine.require_keys(row["evidence_refs"], evidence, row["id"])
            require(isinstance(row["detail"], str) and row["detail"], f"empty coverage gap: {row['id']}")
        seen, by_section = set(), {}
        for row in coverage["records"]:
            section, scope, status = row["section_ref"], row["scope_ref"], row["status"]
            require(section in self.sections and scope in self.sections[section]["scope_refs"],
                    f"coverage record is outside its section scope: {section}")
            key = (section, scope, row.get("instance_ref"), row["capability"])
            require(key not in seen, f"duplicate coverage record: {key}")
            seen.add(key)
            require(status in ("complete", "partial", "not_covered")
                    and (status == "complete" or row["gap_refs"]), f"invalid coverage status: {key}")
            engine.require_keys(row["gap_refs"], gaps, section)
            by_section.setdefault(section, []).append(status)
        for section, row in self.sections.items():
            records = by_section.get(section, [])
            summary = "complete" if records and all(status == "complete" for status in records) else "partial"
            require(records and row["coverage"] == summary, f"coverage summary mismatch: {section}")

    def dma_mapping(self, target, direction, channel_name):
        evidence = self.hardware[0]["evidence"]["evidence"]
        scopes = self.hardware[3]

        def checked(row):
            scope = scopes.get(row["scope_ref"])
            return (scope is not None and engine.applies(scope, target)
                    and row["review_status"] == "source_checked" and row["evidence_refs"]
                    and all(evidence.get(ref, {}).get("review") == "source_checked" for ref in row["evidence_refs"]))

        channels = [channel for controller in self.dma.get("controllers", []) for channel in controller["channels"]
                    if channel_name in (channel["id"], channel["native_name"]) and checked(channel)]
        if len(channels) != 1:
            return None
        channel = channels[0]
        native_direction = {"rx": "peripheral_to_memory", "tx": "memory_to_peripheral"}[direction]
        requests = {row["id"]: row for row in self.dma.get("requests", [])
                    if row["instance_ref"] == target["instance"] and row["direction"] == native_direction and checked(row)}
        bindings = [row for row in self.dma.get("bindings", [])
                    if row["channel_ref"] == channel["id"] and row["request_ref"] in requests
                    and not row.get("when") and checked(row)]
        if len(bindings) != 1:
            return None
        binding = bindings[0]
        return requests[binding["request_ref"]], channel, binding

    def descriptor(self, kind, ref, target):
        descriptor = self.assets.get((ref["id"], ref["version"]))
        require(descriptor is not None and descriptor["kind"] == kind and engine.asset_ref(descriptor) == ref,
                f"{kind} reference does not match the package asset table")
        scopes = self.hardware[3]
        require(any(engine.applies(scopes[scope], target) for scope in descriptor["scope_refs"]),
                f"{kind} does not cover the selected target")
        return descriptor

    def selected_asset(self, supplied, kind, ref, target):
        descriptor = self.descriptor(kind, ref, target)
        path = Path(supplied["path"])
        require(path.is_absolute() and path == Path(os.path.abspath(path)) and path.is_relative_to(self.root),
                f"{kind} path is outside the installed package")
        relative = path.relative_to(self.root).as_posix()
        require(relative in descriptor["files"], f"{kind} path is not pinned by the selected asset")
        return descriptor, relative, self.read_json(relative)

    def ruleset(self, supplied, target):
        ref = self.release["ruleset_ref"]
        descriptor, path, payload = self.selected_asset(supplied, "ruleset", ref, target)
        require(path == f"assessment/{ref['id']}/{ref['version']}.json", "unexpected ruleset payload path")
        require("assessment/index.json" in descriptor["files"], "ruleset does not pin the assessment index")
        identity = {key: ref[key] for key in ("id", "version")}
        require(any(row["asset_ref"] == identity for row in self.read_json("assessment/index.json")["rulesets"]),
                "ruleset is absent from the assessment index")
        executor_ref = payload["executor_ref"]
        object_fields(executor_ref, DEPENDENCY_KEY)
        require(executor_ref["kind"] == "rules_executor" and
                dependency_key(executor_ref) in {dependency_key(row) for row in descriptor["dependency_refs"]},
                "ruleset executor is not pinned by the selected asset")
        executor = self.dependencies[dependency_key(executor_ref)]
        if engine.asset_ref(executor) != engine.registry_ref():
            raise QueryError("package_incompatible", "ruleset requires a different evaluator implementation")
        for key in ("id", "version"):
            require(key not in payload or payload[key] == ref[key], f"ruleset {key} does not match the asset")
        evidence = self.hardware[0]["evidence"]["evidence"]
        for rule in payload["rules"]:
            require(rule["scope_ref"] in descriptor["scope_refs"], f"ruleset does not pin rule scope: {rule['id']}")
            require(all(item["kind"] == "knowledge"
                        and evidence[item["ref"]]["source_ref"] in descriptor["source_refs"]
                        for item in rule["evidence_refs"]), f"ruleset does not pin rule evidence: {rule['id']}")
        return seal_legacy_asset({"id": ref["id"], "version": ref["version"], "checks": payload["checks"],
                                  "rules": payload["rules"], "implementation_registry_ref": engine.registry_ref()},
                                 "RuleSet")

    def sdk_source(self, descriptor, identity, target):
        sdk_ref = self.release["sdk_ref"]
        require("sdk/index.json" in descriptor["files"], "SDK binding does not pin the SDK index")
        index = self.read_json("sdk/index.json")
        sdks = [row for row in index["sdks"] if identity in row["binding_refs"]]
        require(len(sdks) == 1, "SDK index does not uniquely identify the selected binding")
        sdk = sdks[0]
        source = sdk["source_ref"]
        require(source in descriptor["source_refs"]
                and all(sdk[key] == sdk_ref[key] for key in ("id", "version"))
                and self.sources[source]["version"] == sdk_ref["version"]
                and self.sources[source]["fingerprint"] == sdk_ref["content_fingerprint"],
                "SDK release identity does not match the selected SDK source")
        require(any(engine.applies(self.hardware[3][scope], target) for scope in sdk["scope_refs"]),
                "SDK does not cover the selected target")
        return source

    def sdk_binding(self, supplied, target, package_ref):
        ref = self.release["sdk_binding_ref"]
        descriptor, path, payload = self.selected_asset(supplied, "sdk_binding", ref, target)
        sdk_ref = self.release["sdk_ref"]
        require(path == f"sdk/{sdk_ref['id']}/{sdk_ref['version']}/bindings/{ref['id']}/{ref['version']}.json",
                "unexpected SDK binding payload path")
        identity = {key: ref[key] for key in ("id", "version")}
        source = self.sdk_source(descriptor, identity, target)
        require(payload["source_ref"] == source, "SDK binding payload does not match the pinned source")
        for key in ("id", "version"):
            require(key not in payload or payload[key] == ref[key], f"SDK binding {key} does not match the asset")
        pkg, _, _, scopes = self.hardware
        refs = set()
        for binding in payload["bindings"]:
            engine.require_keys([binding["scope_ref"]], scopes, binding["id"])
            refs.update(binding["evidence_refs"])
        evidence = [pkg["evidence"]["evidence"][key] for key in sorted(refs)]
        require(all(record["source_ref"] == source for record in evidence),
                "SDK binding evidence does not belong to the pinned SDK source")
        # The frozen schema accepts only the old prefix. This in-memory token
        # is used solely for equality after the real source identity is pinned.
        projected_sdk = dict(sdk_ref, content_fingerprint=
                             sdk_ref["content_fingerprint"].replace("sha256-tree-v1:", "sha256-tree:"))
        return seal_legacy_asset({
            **identity, "hardware_ref": package_ref, "sdk_ref": projected_sdk,
            "bindings": payload["bindings"], "notice": payload["notice"],
            "sources": [pkg["evidence"]["sources"][source]], "evidence": evidence,
        }, "SdkBindingAsset")

    @contextmanager
    def projected_hardware(self, target, kind):
        # Private evaluator inputs for this request, made from verified data.
        with tempfile.TemporaryDirectory(prefix="kb-series-assess-") as temp:
            root = Path(temp)
            hardware = root / "hardware"
            pkg, system, peripherals, _ = self.hardware
            if not self.clock_within_limits(target, kind):
                peripherals = deepcopy(peripherals)
                peripherals[kind]["resources"][target["instance"]].pop("clock_input_ref", None)
            paths = {"evidence.json": pkg["evidence"], "system/core.json": system, "system/dialect.json": {}}
            sections = [dict(id="system", kind="system", files=["system/core.json", "system/dialect.json"],
                             scope_refs=[], source_refs=[], coverage="partial")]
            for kind, value in peripherals.items():
                name = f"peripherals/{kind}"
                paths[f"{name}/core.json"] = value
                paths[f"{name}/dialect.json"] = {}
                sections.append(dict(id=name, kind="peripheral", files=[f"{name}/core.json", f"{name}/dialect.json"],
                                     scope_refs=[], source_refs=[], coverage="partial"))
            for path, value in paths.items():
                engine.write_json(hardware / path, value)
            (hardware / "NOTICE.md").write_bytes(self.verified_bytes("NOTICE.md"))
            entries = [{"path": path, "sha256": hashlib.sha256((hardware / path).read_bytes()).hexdigest()}
                       for path in sorted(paths.keys() | {"NOTICE.md"})]
            manifest = {
                "package": {key: self.manifest["package"][key] for key in ("id", "version")},
                "format_version": engine.FORMAT, "structure_profile": engine.PROFILE, "query_contract": engine.CONTRACT,
                "files": entries, "sections": sections, "inputs": [
                    {"source_id": key, "version": row["version"], "sha256": row["fingerprint"].split(":")[1]}
                    for key, row in self.sources.items()
                ],
                "dependencies": [], "distribution": "local_only", "notice": "NOTICE.md",
            }
            manifest["content_fingerprint"] = engine.package_digest(manifest)
            engine.write_json(hardware / "manifest.json", manifest)
            yield root, engine.pkg_ref({"manifest": manifest})

    def clock_within_limits(self, target, kind):
        if not any("limits" in row or "required_hz" in row for row in self.raw_clock_nodes):
            return True
        pkg, system, peripherals, scopes = self.hardware
        ctx = {
            "pkg": pkg, "system": system, "target": target, "scopes": scopes,
            "resources": peripherals[kind]["resources"][target["instance"]],
            "snapshot": {"clock_inputs": self.clock_inputs},
        }
        ctx["facts"], ctx["conflicts"] = engine.active_facts(ctx)
        check = engine.check_clock(ctx, "clock")
        return clock_limits_allow(check, system, self.raw_clock_nodes, self.clock_inputs)


def seal_legacy_asset(value, definition):
    value["content_fingerprint"] = engine.digest(value)
    engine.validate_shape(value, definition)
    return value
