"""Read-only configuration assessment for the 0.3 knowledge prototype."""
from __future__ import annotations

import argparse
from fractions import Fraction
import hashlib
import json
from pathlib import Path
import sys

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError

from kbq import QueryError, canonical, pkg_ref, query_clock_path

REPO = Path(__file__).resolve().parents[2]
SCHEMAS = REPO / "docs/mcu-studio/design"
CONTRACT = "mcu-kb-query/0.3"
FORMAT = "mcu-kb/0.3"
PROFILE = "mcu-kb-deep/0.5-review"
SCOPES = ("silicon", "package", "board", "project")
OUTCOMES = {"pass": 0, "not_applicable": 0, "unknown": 1, "unsupported": 2, "conflict": 3}
FILES = {
    "NOTICE.md", "evidence.json", "system/core.json", "system/dialect.json",
}


def parse_json(raw):
    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"duplicate JSON key: {key}")
            result[key] = value
        return result

    def invalid_constant(value):
        raise ValueError(f"non-finite JSON number: {value}")

    return json.loads(raw, object_pairs_hook=unique_object, parse_constant=invalid_constant)


def read_json(path):
    return parse_json(path.read_bytes())


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(canonical(value).encode("utf-8"))


def digest(value):
    return "sha256:" + hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def asset_ref(asset):
    return {key: asset[key] for key in ("id", "version", "content_fingerprint")}


def asset_content(asset):
    return {key: value for key, value in asset.items() if key != "content_fingerprint"}


def registry_ref():
    files = [Path(__file__).resolve(), Path(__file__).with_name("kbq.py"),
             *SCHEMAS.glob("*-PY32F072E*.schema.json")]
    signatures = {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in files}
    return {"id": "mcu-kb-assessment-python", "version": "0.1.0", "content_fingerprint": digest(signatures)}


def validate_shape(value, definition, *, hardware=False):
    suffix = ".hardware.schema.json" if hardware else ".schema.json"
    schema = read_json(SCHEMAS / ("知识库字段设计-PY32F072E" + suffix))
    Draft202012Validator({
        "$schema": schema["$schema"], "$defs": schema["$defs"], "$ref": "#/$defs/" + definition,
    }).validate(value)


def package_digest(manifest):
    return digest({key: manifest[key] for key in (
        "package", "format_version", "query_contract", "structure_profile", "files",
        "sections", "inputs", "dependencies", "distribution", "notice",
    )})


def repack_manifest(directory):
    path = directory / "manifest.json"
    manifest = read_json(path)
    for entry in manifest["files"]:
        entry["sha256"] = hashlib.sha256((directory / entry["path"]).read_bytes()).hexdigest()
    manifest["content_fingerprint"] = package_digest(manifest)
    write_json(path, manifest)
    return {**manifest["package"], "content_fingerprint": manifest["content_fingerprint"]}


def indexed(records, key="id"):
    result = {record[key]: record for record in records}
    if len(result) != len(records):
        raise ValueError(f"duplicate record {key}")
    return result


def require_keys(values, index, label):
    missing = set(values) - index.keys()
    if missing:
        raise ValueError(f"{label} has missing refs: {sorted(missing)}")


def applies(scope, target):
    return all((
        scope["vendor"] == target["vendor"], scope["family"] == target["family"],
        not scope["part_numbers"] or target["part"] in scope["part_numbers"],
        not scope["package_definition_ids"] or target["package_definition_id"] in scope["package_definition_ids"],
        not scope["revisions"] or target.get("silicon_revision") in scope["revisions"],
    ))


def scope_within(child, parent):
    return (
        (child["vendor"], child["family"]) == (parent["vendor"], parent["family"])
        and all(
            not parent[key] or bool(child[key]) and set(child[key]) <= set(parent[key])
            for key in ("part_numbers", "package_definition_ids", "revisions")
        )
    )


def validate_hardware(system, peripherals, evidence):
    sections = [system, *peripherals.values()]
    scope_index = indexed([system["scope"], *system["scopes"]], "scope_id")
    records = indexed([
        item for section in sections
        for records in section.values() if isinstance(records, list)
        for item in records if "id" in item
    ])
    for record in records.values():
        if "scope_ref" in record:
            require_keys([record["scope_ref"]], scope_index, record["id"])
        if "evidence_refs" in record:
            require_keys(record["evidence_refs"], evidence, record["id"])
            if record.get("review_status") == "source_checked":
                if not all(evidence[ref]["review"] == "source_checked" for ref in record["evidence_refs"]):
                    raise ValueError(f"unreviewed evidence for {record['id']}")

    pads = indexed(system["pads"])
    packages = indexed(system["package_definitions"])
    bonds = indexed(system["pad_bonds"])
    positions = set()
    for bond in bonds.values():
        require_keys([bond["package_definition_ref"]], packages, bond["id"])
        if "pad_ref" in bond:
            require_keys([bond["pad_ref"]], pads, bond["id"])
        match = (bond["package_definition_ref"], bond["position"])
        if match in positions or bond["position"] not in packages[match[0]]["positions"]:
            raise ValueError(f"duplicate or uncovered package position {match}")
        positions.add(match)
    for device in system["devices"]:
        require_keys([device["package_definition_ref"]], packages, device["id"])

    instances = indexed([item for section in sections for item in section["instances"]])
    registers = indexed([item for section in sections for item in section["registers"]])
    fields = indexed([item for section in sections for item in section["register_fields"]])
    for register in registers.values():
        require_keys([register["instance_ref"]], instances, register["id"])
        if "base_address" not in instances[register["instance_ref"]]:
            raise ValueError(f"missing register base for {register['id']}")
    for field in fields.values():
        require_keys([field["register_ref"]], registers, field["id"])
        if field["lsb"] + field["width"] > registers[field["register_ref"]]["width_bits"]:
            raise ValueError(f"invalid field extent {field['id']}")
        mask = ((1 << field["width"]) - 1) << field["lsb"]
        if field.get("native_mask", mask) != mask:
            raise ValueError(f"field mask mismatch {field['id']}")

    selectors = indexed(system["selectors"])
    for selector in selectors.values():
        require_keys([selector["field_ref"]], fields, selector["id"])
        field = fields[selector["field_ref"]]
        if any(value >= 1 << field["width"] for value in selector["allowed_values"]):
            raise ValueError(f"selector value exceeds field width {selector['id']}")
    requirements = indexed(system["gpio_requirements"])
    parameters = indexed(system["gpio_parameters"])
    for requirement in requirements.values():
        require_keys([requirement["controller_ref"]], instances, requirement["id"])
        require_keys([requirement["pad_ref"]], pads, requirement["id"])
        require_keys(requirement["required_parameter_refs"], parameters, requirement["id"])
    routes = indexed(system["routes"])
    for route in routes.values():
        require_keys([route["instance"]], instances, route["id"])
        require_keys([route["pad_ref"]], pads, route["id"])
        require_keys(route["requires"], selectors, route["id"])
        gpio_ref = route.get("gpio_requirement_ref")
        if gpio_ref is not None:
            require_keys([gpio_ref], requirements, route["id"])
            if requirements[gpio_ref]["pad_ref"] != route["pad_ref"]:
                raise ValueError(f"route GPIO requirement mismatch {route['id']}")
        if any(value not in selectors[sel]["allowed_values"] for sel, value in route["requires"].items()):
            raise ValueError(f"route uses invalid selector value {route['id']}")
    nodes = indexed(system["clock_nodes"])
    for edge in system["clock_edges"]:
        require_keys([edge["from"], edge["to"]], nodes, edge["id"])
        if edge.get("ratio", {}).get("num", 1) <= 0:
            raise ValueError(f"invalid clock ratio {edge['id']}")
        if "selector_ref" in edge:
            require_keys([edge["selector_ref"]], selectors, edge["id"])
            if edge["value"] not in selectors[edge["selector_ref"]]["allowed_values"]:
                raise ValueError(f"clock edge uses invalid selector value {edge['id']}")
    gates = indexed(system["clock_gates"])
    for gate in gates.values():
        require_keys([gate["instance_ref"]], instances, gate["id"])
        require_keys([gate["field_ref"]], fields, gate["id"])
    for peripheral in peripherals.values():
        if set(peripheral["resources"]) != {item["id"] for item in peripheral["instances"]}:
            raise ValueError("instance/resources key mismatch")
        for instance, resources in peripheral["resources"].items():
            require_keys(resources["routes"], routes, instance)
            gate_ref = resources.get("clock_gate")
            if gate_ref is not None:
                require_keys([gate_ref], gates, instance)
                if gates[gate_ref]["instance_ref"] != instance:
                    raise ValueError("instance gate mismatch")
            clock_ref = resources.get("clock_input_ref")
            if clock_ref is not None:
                require_keys([clock_ref], nodes, instance)
            require_keys([resources["irq"]] if "irq" in resources else [], indexed(system["irqs"]), instance)
            if any(routes[key]["instance"] != instance for key in resources["routes"]):
                raise ValueError("instance route mismatch")
        require_keys([peripheral["scope_ref"]], scope_index, peripheral["class"])
        encodings = indexed(peripheral["encodings"])
        internal = indexed(peripheral.get("adc_internal_sources", []))
        local_instances = indexed(peripheral["instances"])
        for limit in peripheral.get("adc_clock_limits", []):
            require_keys([limit["instance_ref"]], local_instances, limit["id"])
            if limit["min_supply_mv"] > limit["max_supply_mv"] or limit["min_clock_hz"] > limit["max_clock_hz"]:
                raise ValueError("inverted ADC limit range")
        for source in internal.values():
            require_keys([source["enable_field_ref"]], fields, source["id"])
        for channel in peripheral.get("adc_channels", []):
            owner = channel["instance_ref"]
            require_keys([owner], local_instances, channel["id"])
            require_keys([channel["sample_encoding_ref"]], encodings, channel["id"])
            require_keys([channel["sample_field_ref"]], fields, channel["id"])
            if registers[fields[channel["sample_field_ref"]]["register_ref"]]["instance_ref"] != owner:
                raise ValueError("ADC sampling field belongs to another instance")
            if channel["input_kind"] == "external":
                ref = channel["pad_route_ref"]
                require_keys([ref], routes, channel["id"])
                if ref not in peripheral["resources"][owner]["routes"] or routes[ref]["role"] != "analog_input":
                    raise ValueError("ADC route role or owner mismatch")
            else:
                ref = channel["internal_source_ref"]
                require_keys([ref], internal, channel["id"])
                enable = fields[internal[ref]["enable_field_ref"]]
                if enable["width"] != 1 or registers[enable["register_ref"]]["instance_ref"] != owner:
                    raise ValueError("ADC internal enable field mismatch")

    facts = indexed(system["facts"])
    for fact in facts.values():
        require_keys([fact["subject_ref"]], records, fact["id"])
        require_keys(fact.get("supersedes_refs", []), facts, fact["id"])
        pending = list(fact.get("supersedes_refs", []))
        visited = set()
        while pending:
            predecessor = pending.pop()
            if predecessor == fact["id"]:
                raise ValueError("fact supersedes cycle")
            if predecessor in visited:
                continue
            visited.add(predecessor)
            other = facts[predecessor]
            if (
                (fact["subject_ref"], fact["key"]) != (other["subject_ref"], other["key"])
                or not scope_within(scope_index[fact["scope_ref"]], scope_index[other["scope_ref"]])
            ):
                raise ValueError("invalid supersedes scope or subject")
            pending.extend(other.get("supersedes_refs", []))
    return scope_index


def load_hardware(directory):
    directory = directory.resolve()
    manifest = read_json(directory / "manifest.json")
    if not isinstance(manifest, dict) or manifest.get("format_version") != FORMAT:
        raise QueryError("package_incompatible", "unsupported package format")
    validate_shape(manifest, "Manifest", hardware=True)
    sections = indexed(manifest["sections"])
    if "system" not in sections or not sections.keys() <= {"system", "peripherals/usart", "peripherals/adc"}:
        raise ValueError("unexpected prototype section inventory")
    expected = FILES | {f"{section}/{name}.json" for section in sections for name in ("core", "dialect")}
    entries = indexed(manifest["files"], "path")
    if entries.keys() != expected:
        raise ValueError("unexpected prototype file inventory")
    for file in expected | {"manifest.json"}:
        if not (directory / file).resolve().is_relative_to(directory):
            raise ValueError("file reference leaves package")
    if package_digest(manifest) != manifest["content_fingerprint"]:
        raise ValueError("package fingerprint mismatch")
    files = {}
    for path, entry in entries.items():
        raw = (directory / path).read_bytes()
        if hashlib.sha256(raw).hexdigest() != entry["sha256"]:
            raise ValueError(f"file fingerprint mismatch: {path}")
        if path.endswith(".json"):
            files[path] = parse_json(raw)
    system = files["system/core.json"]
    peripherals = {
        name.removeprefix("peripherals/"): files[f"{name}/core.json"]
        for name in sections if name != "system"
    }
    evidence = files["evidence.json"]["evidence"]
    for section in sections.values():
        name = section["id"]
        if set(section["files"]) != {f"{name}/core.json", f"{name}/dialect.json"}:
            raise ValueError(f"section file list mismatch: {name}")
        if files[f"{name}/dialect.json"] != {}:
            raise ValueError(f"prototype does not consume dialect fields: {name}")
    pkg = {"manifest": manifest, "evidence": files["evidence.json"]}
    validate_shape(system, "SystemSection", hardware=True)
    validate_shape(pkg["evidence"], "EvidenceIndex", hardware=True)
    for kind, peripheral in peripherals.items():
        validate_shape(peripheral, "PeripheralSection", hardware=True)
        if peripheral["class"] != kind:
            raise ValueError("peripheral class does not match section")
    for key, record in pkg["evidence"]["sources"].items():
        if key != record["id"]:
            raise ValueError("inconsistent source id")
    for key, record in evidence.items():
        if key != record["id"]:
            raise ValueError("inconsistent evidence id")
    scopes = validate_hardware(system, peripherals, evidence)
    sources = pkg["evidence"]["sources"]
    for record in evidence.values():
        require_keys([record["source_ref"]], sources, record["id"])
    for section in sections.values():
        require_keys(section["source_refs"], sources, section["id"])
        require_keys(section["scope_refs"], scopes, section["id"])
    for entry in manifest["inputs"]:
        require_keys([entry["source_id"]], sources, "manifest input")
        source = sources[entry["source_id"]]
        if source["version"] != entry["version"] or source["fingerprint"].split(":")[-1] != entry["sha256"]:
            raise ValueError("manifest source binding mismatch")
    return pkg, system, peripherals, scopes


def evid(kind, *refs):
    return [{"kind": kind, "ref": ref} for ref in dict.fromkeys(refs)]


def result(check_id, outcome, *, evidence=(), subjects=(), reason=None, details=None):
    check = {"id": check_id, "outcome": outcome, "subject_refs": list(dict.fromkeys(subjects)),
             "evidence_refs": list(evidence), "gap_refs": []}
    if reason:
        check["reason"] = reason
    if details is not None:
        check["details"] = details
    return check


def evidence_for(*records):
    return evid("knowledge", *(ref for record in records for ref in record["evidence_refs"]))


def aggregate(checks):
    primary = max(checks, key=lambda check: OUTCOMES[check["outcome"]])
    if OUTCOMES[primary["outcome"]]:
        return primary["outcome"], primary["reason"]
    if any(check["outcome"] == "pass" for check in checks):
        return "known", None
    raise ValueError("assessment contains no applicable checks")


def rational(number):
    return {"num": number.numerator, "den": number.denominator}


def active_facts(ctx):
    selected = [
        fact for fact in ctx["system"]["facts"] if fact["review_status"] == "source_checked"
        and applies(ctx["scopes"][fact["scope_ref"]], ctx["target"])
    ]
    defeated = {ref for fact in selected for ref in fact.get("supersedes_refs", [])}
    active = [fact for fact in selected if fact["id"] not in defeated]
    groups = {}
    for record in active:
        groups.setdefault((record["subject_ref"], record["key"]), []).append(record)
    conflicts = [record for group in groups.values() if len({(type(r["value"]), r["value"]) for r in group}) > 1
                 for record in group]
    return groups, conflicts


def check_instance(ctx, check_id):
    return result(check_id, "pass", evidence=evidence_for(ctx["device"], ctx["instance"]),
                  subjects=[ctx["instance"]["id"], ctx["device"]["id"]])


def check_serial_format(ctx, check_id):
    config = ctx["config"]
    parameters = {k: config[k] for k in ("data_bits", "parity", "stop_bits", "oversampling", "flow_control")}
    native_width = config["data_bits"] + (config["parity"] != "none")
    details = {"native_word_length": native_width}
    capabilities = [
        item for item in ctx["peripheral"]["capabilities"]
        if item["feature"] == "async_8n1" and item["review_status"] == "source_checked"
        and ctx["instance"]["id"] in item["instance_refs"]
        and applies(ctx["scopes"][item["scope_ref"]], ctx["target"])
    ]
    if len(capabilities) != 1:
        return result(check_id, "unknown", reason="assessment_feature_not_covered")
    capability = capabilities[0]
    if parameters != capability["conditions"] or config["direction"] != "tx_rx":
        return result(check_id, "unknown", reason="assessment_feature_not_covered",
                      details=details, evidence=evidence_for(capability))
    if capability["conclusion"] == "unsupported":
        negative = indexed(ctx["peripheral"]["negative_facts"]).get(capability["negative_fact_ref"])
        if (negative and negative["review_status"] == "source_checked"
                and negative["subject_ref"] == ctx["instance"]["id"] and negative["feature"] == capability["feature"]
                and applies(ctx["scopes"][negative["scope_ref"]], ctx["target"])):
            return result(check_id, "unsupported", reason="negative_fact", subjects=[negative["id"]],
                          evidence=evidence_for(capability, negative), details=details)
    if capability["conclusion"] != "supported":
        return result(check_id, "unknown", reason="assessment_feature_not_covered", details=details)
    return result(check_id, "pass", details=details, evidence=evidence_for(capability))


def check_clock(ctx, check_id):
    if ctx["conflicts"]:
        return result(check_id, "conflict", reason="fact_mismatch", evidence=evidence_for(*ctx["conflicts"]),
                      subjects=[record["id"] for record in ctx["conflicts"]])
    snapshot = ctx["snapshot"].get("clock_inputs")
    if not snapshot:
        return result(check_id, "unknown", reason="clock_path_incomplete")
    covered = indexed(ctx["system"]["selectors"])
    for key, value in snapshot["path_selections"].items():
        if key not in covered or value not in covered[key]["allowed_values"]:
            return result(check_id, "unknown", reason="clock_path_incomplete",
                          details={"selector_ref": key, "value": value})
    target = ctx["resources"].get("clock_input_ref")
    if target is None:
        return result(check_id, "unknown", reason="clock_path_incomplete")
    nodes = [dict(node, freq_hz=node.get("frequency_hz")) for node in ctx["system"]["clock_nodes"]
             if applies(ctx["scopes"][node["scope_ref"]], ctx["target"]) and node["review_status"] == "source_checked"]
    external = {}
    for node in nodes:
        bounds = node.get("external_frequency_range_hz")
        selection = snapshot["source_inputs"].get(node["id"], {})
        if bounds and selection.get("kind") == "external" and "nominal_frequency_hz" in selection:
            node["freq_hz"] = selection["nominal_frequency_hz"]
            external[node["id"]] = (bounds, selection)
    eligible = {node["id"] for node in nodes}
    edges = []
    for datum in ctx["system"]["clock_edges"]:
        if datum["from"] not in eligible or datum["to"] not in eligible:
            continue
        if not applies(ctx["scopes"][datum["scope_ref"]], ctx["target"]) or datum["review_status"] != "source_checked":
            continue
        edge = dict(datum)
        if "ratio" in edge:
            ratio = Fraction(edge["ratio"]["num"], edge["ratio"]["den"])
            # The frozen resolver accepts integers exactly. Other ratios are outside this slice.
            if ratio.denominator != 1:
                return result(check_id, "unknown", reason="clock_path_incomplete")
            edge["ratio"] = ratio.numerator
        edges.append(edge)
    if target not in eligible:
        return result(check_id, "unknown", reason="clock_path_incomplete")
    used_facts = {}
    for edge in edges:
        for key in edge["when"]:
            group = ctx["facts"].get((edge["to"], key))
            if group:
                if key in used_facts and used_facts[key] != group[0]["value"]:
                    return result(check_id, "conflict", reason="fact_mismatch", evidence=evidence_for(*group))
                used_facts[key] = group[0]["value"]
    proxy = {**ctx["pkg"], "system": {"core": {
        "scope": {**ctx["system"]["scope"], "facts": used_facts},
        "clock": {"nodes": nodes, "edges": edges},
    }}}
    try:
        path = query_clock_path(proxy, target, snapshot["path_selections"])
    except QueryError:
        return result(check_id, "unknown", reason="clock_path_incomplete")
    if path["status"] != "known":
        return result(check_id, path["status"], reason=path["reason"], details=path["data"])
    value = path["data"]["freq_hz"]
    external_evidence = []
    source = path["data"]["path"][0]
    if source in external:
        bounds, selection = external[source]
        nominal = selection["nominal_frequency_hz"]
        external_evidence = selection["evidence_refs"]
        if not bounds["min"] <= nominal <= bounds["max"]:
            return result(check_id, "conflict", reason="clock_source_out_of_range",
                          evidence=[*evidence_for(next(node for node in nodes if node["id"] == source)), *external_evidence],
                          subjects=[source], details={"nominal_frequency_hz": nominal, "allowed_frequency_hz": bounds})
    if type(value) is not int:
        return result(check_id, "unknown", reason="frequency_unknown")
    selected_nodes = [node for node in nodes if node["id"] in path["data"]["path"]]
    selected_edges = [edge for edge in edges if edge["id"] in path["data"]["edges"]]
    fact_records = [record for edge in selected_edges for key in edge["when"]
                    for record in ctx["facts"].get((edge["to"], key), [])]
    evidence = [*evidence_for(*selected_nodes, *selected_edges, *fact_records), *snapshot["evidence_refs"], *external_evidence]
    ctx["clock"] = (value, evidence)
    return result(check_id, "pass", evidence=evidence, details=path["data"])


def derivation_matches_rule(rule, derivation):
    value_types = {"integer": int, "rational": dict, "boolean": bool, "string": str}
    for spec_key, value_key in (("input_spec", "input_values"), ("output_spec", "output_values")):
        spec = rule[spec_key]
        values = derivation[value_key]
        if values.keys() != spec.keys() or any(type(value) is not value_types[spec[key]["type"]]
                                                for key, value in values.items()):
            return False
    return True


def check_baud(ctx, check_id):
    conf = ctx["config"]
    if "clock" not in ctx:
        return result(check_id, "unknown", reason="clock_path_incomplete")
    if conf["oversampling"] != 16:
        return result(check_id, "unknown", reason="assessment_feature_not_covered")
    frequency, evidence = ctx["clock"]
    baud = conf["baud_rate_bps"]
    hundredths = frequency * 25 // (4 * baud)
    mantissa, remainder = divmod(hundredths, 100)
    brr = 16 * mantissa + (16 * remainder + 50) // 100
    if not 16 <= brr <= 65535:
        return result(check_id, "conflict", reason="parameter_combination_invalid", evidence=evidence)
    actual = Fraction(frequency, brr)
    error = (actual / baud - 1) * 1_000_000
    rule = ctx["rules"][check_id]
    tolerance = conf["max_abs_baud_error_ppm"]
    evidence = [*evidence, *rule["evidence_refs"], *evid("project", conf["baud_tolerance_source_ref"])]
    derivation = {
        "id": check_id, "rule_ref": f'{ctx["ruleset"]["id"]}/{ctx["ruleset"]["version"]}#{rule["id"]}',
        "input_values": {"clock_hz": frequency, "baud_rate_bps": baud, "oversampling": 16,
                         "max_abs_baud_error_ppm": tolerance},
        "output_values": {"brr": brr, "actual_baud_bps": rational(actual), "signed_error_ppm": rational(error)},
        "evidence_refs": evidence,
    }
    if not derivation_matches_rule(rule, derivation):
        return result(check_id, "unknown", reason="required_check_unavailable")
    ctx["derivations"].append(derivation)
    if abs(error) > tolerance:
        return result(check_id, "conflict", reason="baud_tolerance_exceeded", evidence=evidence)
    return result(check_id, "pass", evidence=evidence, details={"derivation_ref": check_id})


def check_gate_requirements(ctx, check_id):
    if "clock_gate" not in ctx["resources"]:
        return result(check_id, "unknown", reason="required_check_unavailable")
    required = {ctx["resources"]["clock_gate"]}
    route_ids = set(ctx["resources"]["routes"])
    requirements = {route.get("gpio_requirement_ref") for route in ctx["system"]["routes"] if route["id"] in route_ids}
    controllers = {req["controller_ref"] for req in ctx["system"]["gpio_requirements"] if req["id"] in requirements}
    if ctx.get("adc_channel", {}).get("input_kind") == "internal":
        controllers.clear()
    gates = [gate for gate in ctx["system"]["clock_gates"]
             if gate["id"] in required or gate["instance_ref"] in controllers]
    if not required <= {gate["id"] for gate in gates} or not controllers <= {gate["instance_ref"] for gate in gates}:
        return result(check_id, "unknown", reason="required_check_unavailable")
    if not all(applies(ctx["scopes"][gate["scope_ref"]], ctx["target"]) and gate["review_status"] == "source_checked" for gate in gates):
        return result(check_id, "unknown", reason="required_check_unavailable")
    return result(check_id, "pass", evidence=evidence_for(*gates), subjects=[gate["id"] for gate in gates])


def check_routes(ctx, check_id):
    config = ctx["config"]
    routes = indexed(ctx["system"]["routes"])
    selector_index = indexed(ctx["system"]["selectors"])
    pads = indexed(ctx["system"]["pads"])
    fields = indexed([*ctx["system"]["register_fields"], *ctx["peripheral"]["register_fields"]])
    if "adc_channel" in ctx:
        roles = ("analog_input",)
        requested_routes = {"analog_input": ctx["adc_channel"]["pad_route_ref"]}
    else:
        roles = ("tx", "rx") if config["direction"] == "tx_rx" else (config["direction"],)
        requested_routes = config["route_refs"]
    chosen = []
    required = {}
    proofs = []
    for role in roles:
        ref = requested_routes.get(role)
        route = routes.get(ref)
        if not route or ref not in ctx["resources"]["routes"] or route["role"] != role:
            return result(check_id, "unknown", reason="route_not_covered", details={"role": role})
        pad = pads[route["pad_ref"]]
        if any(not applies(ctx["scopes"][item["scope_ref"]], ctx["target"]) for item in (route, pad)):
            return result(check_id, "unknown", reason="route_not_covered", subjects=[ref])
        if any(item["review_status"] != "source_checked" for item in (route, pad)):
            return result(check_id, "unknown", reason="route_evidence_pending", subjects=[ref])
        for key, expected in route["when"].items():
            fixed = ctx["facts"].get((route["id"], key), [])
            if not fixed:
                return result(check_id, "unknown", reason="fixed_fact_missing", subjects=[ref])
            if any(type(item["value"]) is not type(expected) or item["value"] != expected for item in fixed):
                return result(check_id, "conflict", reason="fact_mismatch", evidence=evidence_for(*fixed))
            proofs.extend(fixed)
        for key, value in route["requires"].items():
            required.setdefault(key, set()).add(value)
        chosen.append(route)
        proofs.extend((route, pad))

    selection_details = []
    selected = config.get("route_selections", {})
    for selector_ref, values in sorted(required.items()):
        selector = selector_index[selector_ref]
        field = fields[selector["field_ref"]]
        selection = {"selector_ref": selector_ref, "native_field": field["native_name"],
                     "required_values": sorted(values)}
        if selector_ref in selected:
            selection["selected_value"] = selected[selector_ref]
        selection_details.append(selection)
        if any(not applies(ctx["scopes"][item["scope_ref"]], ctx["target"]) for item in (selector, field)):
            return result(check_id, "unknown", reason="route_not_covered", details=selection)
        if any(item["review_status"] != "source_checked" for item in (selector, field)):
            return result(check_id, "unknown", reason="route_evidence_pending", details=selection)
        proofs.extend((selector, field))

    subjects = [route["id"] for route in chosen]
    evidence = evidence_for(*proofs)
    details = {"selectors": selection_details}
    if any(len(values) > 1 for values in required.values()):
        return result(check_id, "conflict", reason="selector_conflict",
                      evidence=evidence, subjects=subjects, details=details)
    if any(key in selected and selected[key] not in values for key, values in required.items()):
        return result(check_id, "conflict", reason="selection_mismatch",
                      evidence=evidence, subjects=subjects, details=details)
    if required.keys() - selected.keys():
        return result(check_id, "unknown", reason="selector_value_missing",
                      evidence=evidence, subjects=subjects, details=details)
    if len({route["pad_ref"] for route in chosen}) != len(chosen):
        return result(check_id, "conflict", reason="selector_conflict",
                      evidence=evidence, subjects=subjects, details=details)
    ctx["chosen"] = chosen
    return result(check_id, "pass", evidence=evidence, subjects=subjects, details=details)


def check_gpio(ctx, check_id):
    if "chosen" not in ctx:
        return result(check_id, "unknown", reason="route_not_covered")
    requirements = indexed(ctx["system"]["gpio_requirements"])
    params = indexed(ctx["system"]["gpio_parameters"])
    encodings = indexed(ctx["system"]["gpio_encodings"])
    checks = []
    for route in ctx["chosen"]:
        pad = route["pad_ref"]
        requirement = requirements.get(route.get("gpio_requirement_ref"))
        if requirement is None:
            return result(check_id, "unknown", reason="gpio_configuration_missing", subjects=[pad])
        if requirement["review_status"] != "source_checked" or not applies(ctx["scopes"][requirement["scope_ref"]], ctx["target"]):
            return result(check_id, "unknown", reason="gpio_configuration_missing")
        conf = ctx["config"]["gpio"].get(pad)
        evidence = evidence_for(requirement)
        if not conf:
            return result(check_id, "unknown", reason="gpio_configuration_missing", subjects=[pad])
        if conf["requirement_ref"] != requirement["id"]:
            return result(check_id, "conflict", reason="gpio_configuration_conflict", evidence=evidence, subjects=[pad])
        values = conf["values"]
        keys = {params[ref]["semantic_key"] for ref in requirement["required_parameter_refs"]}
        if any(key in values and values[key] != value for key, value in requirement["fixed_values"].items()):
            return result(check_id, "conflict", reason="gpio_configuration_conflict", evidence=evidence, subjects=[pad])
        if not keys <= values.keys():
            return result(check_id, "unknown", reason="gpio_configuration_missing", evidence=evidence, subjects=[pad])
        for key in keys:
            parameter = next(params[ref] for ref in requirement["required_parameter_refs"] if params[ref]["semantic_key"] == key)
            encoding = encodings.get(parameter.get("encoding_ref"))
            if not encoding or encoding["review_status"] != "source_checked" or not applies(ctx["scopes"][encoding["scope_ref"]], ctx["target"]):
                return result(check_id, "unknown", reason="gpio_configuration_missing", evidence=evidence, subjects=[pad])
            if not any(not row["when"] and type(row["value"]) is type(values[key]) and row["value"] == values[key] for row in encoding["rows"]):
                return result(check_id, "conflict", reason="gpio_configuration_conflict", evidence=evidence_for(requirement, encoding), subjects=[pad])
        checks.append(requirement)
    return result(check_id, "pass", evidence=evidence_for(*checks), subjects=[requirement["pad_ref"] for requirement in checks])


def check_pin_bonds(ctx, check_id):
    if "chosen" not in ctx:
        return result(check_id, "unknown", reason="package_pin_missing")
    matches = {}
    package = ctx["target"]["package_definition_id"]
    for route in ctx["chosen"]:
        bonds = [bond for bond in ctx["system"]["pad_bonds"]
                 if bond["package_definition_ref"] == package and bond.get("pad_ref") == route["pad_ref"]]
        if len(bonds) != 1:
            return result(check_id, "unknown", reason="package_pin_missing")
        bond = bonds[0]
        evidence_index = ctx["pkg"]["evidence"]["evidence"]
        if any(evidence_index[ref]["review"] != "source_checked" for ref in bond["evidence_refs"]):
            return result(check_id, "unknown", reason="package_pin_missing",
                          evidence=evidence_for(bond), subjects=[bond["id"]])
        matches[route["role"]] = bonds[0]
    ctx["bonds"] = matches
    return result(check_id, "pass", evidence=evidence_for(*matches.values()),
                  subjects=[bond["id"] for bond in matches.values()],
                  details={"positions": {role: bond["position"] for role, bond in matches.items()}})


def check_wiring(ctx, check_id):
    board = ctx["snapshot"].get("board_inputs")
    profile = ctx["release"].get("board_profile_ref")
    if not board or not profile or "bonds" not in ctx:
        return result(check_id, "unknown", reason="board_mapping_missing")
    if (board["profile_ref"], board["revision"], digest(board)) != (profile["id"], profile["revision"], profile["content_fingerprint"]):
        return result(check_id, "conflict", reason="snapshot_mismatch", evidence=board["evidence_refs"])
    endpoints = indexed(board["endpoints"], "pad_bond_ref")
    for role, bond in ctx["bonds"].items():
        endpoint = endpoints.get(bond["id"])
        expected = "out" if role == "tx" else "in"
        if not endpoint or not endpoint["constraints"]:
            return result(check_id, "unknown", reason="board_mapping_missing")
        if endpoint["direction"] not in (expected, "bidirectional"):
            return result(check_id, "conflict", reason="parameter_combination_invalid", evidence=board["evidence_refs"])
    return result(check_id, "pass", evidence=board["evidence_refs"],
                  subjects=[bond["id"] for bond in ctx["bonds"].values()])


def check_occupancy(ctx, check_id):
    resources = ctx["snapshot"].get("project_resources")
    if not resources or "chosen" not in ctx:
        return result(check_id, "unknown", reason="resource_coverage_missing")
    checked = [ctx["instance"]["id"], *(route["pad_ref"] for route in ctx["chosen"])]
    uses = [item for item in resources["usages"] if item["resource_ref"] in checked]
    if uses:
        evidence = [*resources["evidence_refs"], *(ref for use in uses for ref in use["evidence_refs"])]
        return result(check_id, "conflict", reason="resource_occupied", evidence=evidence,
                      details={"usages": uses}, subjects=checked)
    if not set(checked) <= set(resources["coverage"]):
        return result(check_id, "unknown", reason="resource_coverage_missing", subjects=checked)
    return result(check_id, "pass", evidence=resources["evidence_refs"], subjects=checked)


def check_irq(ctx, check_id):
    resources = ctx["resources"]
    irq = indexed(ctx["system"]["irqs"]).get(resources.get("irq"))
    return result(check_id, "unknown", reason="irq_configuration_missing",
                  subjects=[irq["id"]] if irq else [], evidence=evidence_for(irq) if irq else [])


def check_dma(ctx, check_id):
    return result(check_id, "unknown", reason="dma_request_unmapped", subjects=ctx["resources"]["dma_requests"])


def check_sdk_binding(ctx, check_id):
    missing = result(check_id, "unknown", reason="sdk_binding_not_covered")
    if ctx["config"]["oversampling"] != 16 or ctx["config"]["parity"] != "none" or ctx["config"]["data_bits"] != 8:
        return missing
    for gpio in ctx["config"]["gpio"].values():
        if gpio["values"].get("gpio.output_type") != "push_pull":
            return missing
    try:
        asset = read_json(ctx["directory"] / "sdk-binding.json")
        validate_shape(asset, "SdkBindingAsset")
        if (
            digest(asset_content(asset)) != asset["content_fingerprint"]
            or asset_ref(asset) != ctx["release"].get("sdk_binding_ref")
            or asset["sdk_ref"] != ctx["release"].get("sdk_ref")
            or asset["hardware_ref"] != pkg_ref(ctx["pkg"])
        ):
            return missing
        sources = indexed(asset["sources"])
        evidence = indexed(asset["evidence"])
        for record in evidence.values():
            require_keys([record["source_ref"]], sources, record["id"])
        obligations = indexed(ctx["peripheral"]["obligations"])
        instances = indexed([*ctx["system"]["instances"], *ctx["peripheral"]["instances"]])
        for entry in asset["bindings"]:
            require_keys(entry["instance_refs"], instances, entry["id"])
            require_keys(entry["obligation_refs"], obligations, entry["id"])
        bindings = [
            entry for entry in asset["bindings"]
            if entry["review_status"] == "source_checked"
            and entry["scope_ref"] in ctx["scopes"]
            and applies(ctx["scopes"][entry["scope_ref"]], ctx["target"])
            and all(evidence[ref]["review"] == "source_checked" for ref in entry["evidence_refs"])
        ]
        indexed(asset["bindings"])
        groups = []
        instance = ctx["instance"]["id"]
        groups.append([b for b in bindings if b["mode"] == ctx["config"]["mode"]
                       and instance in b["instance_refs"] and "transfer_direction" not in b])
        controllers = indexed(ctx["system"]["gpio_requirements"])
        chosen = ctx.get("chosen", [])
        if any(route.get("gpio_requirement_ref") not in controllers for route in chosen):
            return missing
        for controller in sorted({controllers[route["gpio_requirement_ref"]]["controller_ref"] for route in chosen}):
            groups.append([b for b in bindings if b["mode"] == "alternate" and controller in b["instance_refs"]])
        for direction, plan in ctx["config"]["transfer"].items():
            groups.append([b for b in bindings if b["mode"] == ctx["config"]["mode"]
                           and instance in b["instance_refs"] and b.get("transfer_direction") == direction
                           and b.get("method") == plan["method"]])
        if "chosen" not in ctx or any(len(group) != 1 for group in groups):
            return missing
        needed = [group[0] for group in groups]
    except (OSError, ValueError, KeyError, TypeError, ValidationError):
        return missing
    return result(check_id, "pass", evidence=evid("sdk_binding", *(ref for entry in needed for ref in entry["evidence_refs"])),
                  subjects=[entry["id"] for entry in needed], details={"apis": [entry["api"] for entry in needed]})


def checked_for_target(ctx, record):
    return record["review_status"] == "source_checked" and applies(ctx["scopes"][record["scope_ref"]], ctx["target"])


def check_adc_channel(ctx, check_id):
    peripheral = ctx["peripheral"]
    ref = ctx["config"]["channel_ref"]
    channel = indexed(peripheral.get("adc_channels", [])).get(ref)
    if (channel is None or channel["instance_ref"] != ctx["instance"]["id"]
            or not checked_for_target(ctx, channel)):
        return result(check_id, "unknown", reason="adc_channel_not_covered", subjects=[ref])
    records = [channel]
    details = {key: channel[key] for key in ("native_channel", "input_kind")}
    if channel["input_kind"] == "internal":
        source = indexed(peripheral.get("adc_internal_sources", []))[channel["internal_source_ref"]]
        fields = indexed(peripheral["register_fields"])
        field = fields[source["enable_field_ref"]]
        if not all(checked_for_target(ctx, item) for item in (source, field)):
            return result(check_id, "unknown", reason="adc_channel_not_covered", subjects=[ref])
        ctx["adc_source"] = source
        details.update(internal_source=source["native_name"], enable_field=field["native_name"])
        records.extend((source, field))
    ctx["adc_channel"] = channel
    return result(check_id, "pass", evidence=evidence_for(*records), subjects=[item["id"] for item in records],
                  details=details)


def check_adc_enable(ctx, check_id):
    source = ctx["adc_source"]
    enabled = ctx["config"].get("internal_source_enabled")
    evidence = evidence_for(source)
    subjects = [source["enable_field_ref"]]
    if enabled is None:
        return result(check_id, "unknown", reason="adc_internal_enable_missing", evidence=evidence, subjects=subjects)
    if not enabled:
        return result(check_id, "conflict", reason="adc_internal_source_disabled", evidence=evidence, subjects=subjects)
    return result(check_id, "pass", evidence=evidence, subjects=subjects)


def check_adc_startup(ctx, check_id):
    source = ctx["adc_source"]
    wait = ctx["config"].get("startup_wait_us")
    minimum = source["min_startup_wait_us"]
    evidence = evidence_for(source)
    details = {"required_wait_us": minimum}
    if wait is None:
        return result(check_id, "unknown", reason="adc_startup_wait_missing", evidence=evidence, details=details)
    details["configured_wait_us"] = wait
    if wait < minimum:
        return result(check_id, "conflict", reason="adc_startup_wait_too_short", evidence=evidence, details=details)
    return result(check_id, "pass", evidence=evidence, details=details)


def check_adc_clock_limit(ctx, check_id):
    limits = [item for item in ctx["peripheral"].get("adc_clock_limits", [])
              if item["instance_ref"] == ctx["instance"]["id"] and checked_for_target(ctx, item)]
    if not limits:
        return result(check_id, "unknown", reason="required_check_unavailable")
    supply = ctx["config"].get("analog_supply_mv")
    if supply is None:
        return result(check_id, "unknown", reason="adc_analog_supply_missing", evidence=evidence_for(*limits))
    applicable_limits = [limit for limit in limits if limit["min_supply_mv"] <= supply <= limit["max_supply_mv"]]
    if not applicable_limits:
        return result(check_id, "conflict", reason="adc_analog_supply_out_of_range",
                      evidence=evidence_for(*limits), details={"analog_supply_mv": supply})
    if "clock" not in ctx:
        return result(check_id, "unknown", reason="frequency_unknown")
    clock, clock_evidence = ctx["clock"]
    minimum = max(item["min_clock_hz"] for item in applicable_limits)
    maximum = min(item["max_clock_hz"] for item in applicable_limits)
    details = {"analog_supply_mv": supply, "clock_hz": clock, "min_clock_hz": minimum, "max_clock_hz": maximum}
    evidence = [*clock_evidence, *evidence_for(*applicable_limits)]
    if not minimum <= clock <= maximum:
        return result(check_id, "conflict", reason="adc_clock_out_of_range", evidence=evidence, details=details)
    ctx["adc_clock_verified"] = True
    return result(check_id, "pass", evidence=evidence, details=details)


def check_adc_sample(ctx, check_id):
    if "adc_channel" not in ctx:
        return result(check_id, "unknown", reason="adc_channel_not_covered")
    channel = ctx["adc_channel"]
    code = ctx["config"].get("sample_time_code")
    encoding = indexed(ctx["peripheral"]["encodings"])[channel["sample_encoding_ref"]]
    field = indexed(ctx["peripheral"]["register_fields"])[channel["sample_field_ref"]]
    rows = [row for row in encoding["rows"] if not row["when"] and row["field_values"].get(field["id"]) == code]
    if (code is None or len(rows) != 1 or not all(checked_for_target(ctx, item) for item in (encoding, field))
            or type(rows[0]["value"]) is not int or rows[0]["value"] <= 0):
        return result(check_id, "unknown", reason="adc_sampling_time_missing", evidence=evidence_for(channel))
    if "adc_clock_verified" not in ctx:
        return result(check_id, "unknown", reason="frequency_unknown")
    clock_hz, clock_evidence = ctx["clock"]
    cycles_x2 = rows[0]["value"]
    time_us = Fraction(cycles_x2 * 500_000, clock_hz)
    source = ctx.get("adc_source")
    evidence = [*clock_evidence, *evidence_for(channel, encoding, field)]
    sample_inputs = {"clock_hz": clock_hz, "sample_cycles_x2": cycles_x2, "sample_time_code": code}
    details = {"derivation_ref": check_id}
    if source:
        evidence.extend(evidence_for(source))
        details["min_sample_time_us"] = source["min_sample_time_us"]
    rule = ctx["rules"][check_id]
    derivation = {
        "id": check_id, "rule_ref": f'{ctx["ruleset"]["id"]}/{ctx["ruleset"]["version"]}#{rule["id"]}',
        "input_values": sample_inputs, "output_values": {"sample_time_us": rational(time_us)},
        "evidence_refs": evidence,
    }
    if not derivation_matches_rule(rule, derivation):
        return result(check_id, "unknown", reason="required_check_unavailable")
    ctx["derivations"].append(derivation)
    if source and time_us < source["min_sample_time_us"]:
        return result(check_id, "conflict", reason="adc_sampling_time_too_short", evidence=evidence, details=details)
    return result(check_id, "pass", evidence=evidence, details=details)


def applicable(ctx, implementation_id):
    if implementation_id.startswith("applicable.adc."):
        channel = ctx.get("adc_channel")
        return None if channel is None else channel["input_kind"] == implementation_id.rsplit(".", 1)[1]
    methods = ctx["config"]["transfer"]
    if implementation_id == "applicable.dma":
        return any(item["method"] == "dma" for item in methods.values())
    direction = implementation_id.removeprefix("applicable.irq.")
    return methods.get(direction, {}).get("method") == "interrupt"


CHECK_FUNCTIONS = {
    "check.instance": check_instance, "check.serial_format": check_serial_format, "check.clock": check_clock,
    "check.baud": check_baud, "check.gates": check_gate_requirements, "check.routes": check_routes,
    "check.gpio": check_gpio, "check.irq": check_irq, "check.dma": check_dma,
    "check.bonds": check_pin_bonds, "check.wiring": check_wiring, "check.occupancy": check_occupancy,
    "check.sdk_binding": check_sdk_binding,
    "check.adc_channel": check_adc_channel, "check.adc_enable": check_adc_enable,
    "check.adc_startup": check_adc_startup, "check.adc_sample": check_adc_sample,
    "check.adc_clock_limit": check_adc_clock_limit,
}
APPLICABILITY = {"applicable.irq.rx", "applicable.irq.tx", "applicable.dma",
                 "applicable.adc.external", "applicable.adc.internal"}
CHECK_LAYOUT = [
    ("instance", "silicon", "check.instance", None, []),
    ("serial_format", "silicon", "check.serial_format", None, ["instance"]),
    ("clock", "silicon", "check.clock", None, ["instance"]),
    ("baud", "silicon", "check.baud", None, ["clock"]),
    ("gate_requirements", "silicon", "check.gates", None, ["instance"]),
    ("routes", "silicon", "check.routes", None, ["instance"]),
    ("gpio", "silicon", "check.gpio", None, ["routes"]),
    ("irq_rx", "silicon", "check.irq", "applicable.irq.rx", ["instance"]),
    ("irq_tx", "silicon", "check.irq", "applicable.irq.tx", ["instance"]),
    ("dma", "silicon", "check.dma", "applicable.dma", ["instance"]),
    ("pin_bonds", "package", "check.bonds", None, ["routes"]),
    ("wiring", "board", "check.wiring", None, ["pin_bonds"]),
    ("occupancy", "project", "check.occupancy", None, ["routes"]),
    ("sdk_binding", None, "check.sdk_binding", None, ["gpio"]),
]



PIN_ROUTING_LAYOUT = [entry for entry in CHECK_LAYOUT if entry[0] in {"instance", "routes", "pin_bonds"}]


ADC_SAMPLING_LAYOUT = [
    ("instance", "silicon", "check.instance", None, []),
    ("adc_channel", "silicon", "check.adc_channel", None, ["instance"]),
    ("clock", "silicon", "check.clock", None, ["instance"]),
    ("adc_clock_limit", "silicon", "check.adc_clock_limit", None, ["clock"]),
    ("gate_requirements", "silicon", "check.gates", None, ["adc_channel"]),
    ("routes", "silicon", "check.routes", "applicable.adc.external", ["adc_channel"]),
    ("gpio", "silicon", "check.gpio", "applicable.adc.external", ["routes"]),
    ("adc_enable", "silicon", "check.adc_enable", "applicable.adc.internal", ["adc_channel"]),
    ("adc_startup", "silicon", "check.adc_startup", "applicable.adc.internal", ["adc_enable"]),
    ("adc_sample", "silicon", "check.adc_sample", None, ["adc_channel", "adc_clock_limit"]),
    ("pin_bonds", "package", "check.bonds", "applicable.adc.external", ["routes"]),
]


def load_rules(directory, release, layout):
    ruleset = read_json(directory / "ruleset.json")
    validate_shape(ruleset, "RuleSet")
    if asset_ref(ruleset) != release["ruleset_ref"] or digest(asset_content(ruleset)) != ruleset["content_fingerprint"]:
        raise ValueError("ruleset fingerprint mismatch")
    if ruleset["implementation_registry_ref"] != registry_ref():
        raise QueryError("rule_implementation_mismatch", "rule implementation or query code has changed")
    indexed(ruleset["checks"])
    rules = indexed(ruleset["rules"])
    actual = []
    for check in ruleset["checks"]:
        rule = rules[check["rule_ref"]]
        if rule["implementation_id"] not in CHECK_FUNCTIONS:
            raise ValueError("unregistered check")
        condition = rules.get(check.get("applicability_rule_ref"))
        if "applicability_rule_ref" in check and (not condition or condition["implementation_id"] not in APPLICABILITY):
            raise ValueError("unregistered applicability rule")
        scope = check.get("scope")
        if check["dimension"] != ("hardware" if scope else "sdk"):
            raise ValueError("check dimension mismatch")
        actual.append((check["id"], scope, rule["implementation_id"],
                       condition["implementation_id"] if condition else None, check["after_refs"]))
    if actual != layout:
        raise ValueError("prototype ruleset check layout mismatch")
    return ruleset, rules


def protocol_error(code, detail):
    return {"contract": CONTRACT, "error": {"code": code, "diagnostics": [{"code": code, "detail": detail}]}}


def assessment(directory, request, inputs=None):
    inputs = directory if inputs is None else inputs
    if isinstance(request, dict) and request.get("contract") not in (None, CONTRACT):
        return protocol_error("unsupported_contract", "unsupported query contract")
    if isinstance(request, dict) and request.get("operation") not in (None, "config_assessment"):
        return protocol_error("unsupported_operation", "unsupported assessment operation")
    try:
        validate_shape(request, "ConfigAssessmentRequest")
    except ValidationError as exc:
        return protocol_error("invalid_request", f"{exc.json_path}: {exc.message}")

    arguments = request["arguments"]
    target = arguments["target"]
    data = {key: arguments[key] for key in ("assessment_scope", "assessment_profile", "snapshot_ref", "snapshot_fingerprint")}
    data.update(checks=[], derivations=[])
    response = {"contract": CONTRACT, "package": request["packages"][0], "target": target, "data": data,
                "gaps": [], "diagnostics": []}

    def finish():
        checks = [data["gate_check"]] if "gate_check" in data else data["checks"]
        status, reason = aggregate(checks)
        response.update(status=status, reason=reason)
        validate_shape(response, "ConfigAssessmentResponse")
        return response

    def gate(outcome, reason, detail):
        data["gate_check"] = dict(result("input_binding", outcome, reason=reason, details={"detail": detail}), dimension="input")
        return finish()

    try:
        pkg, system, peripherals, scopes = load_hardware(directory / "hardware")
    except FileNotFoundError as exc:
        reason = "package_unavailable" if exc.filename and Path(exc.filename).name == "manifest.json" else "package_corrupt"
        return gate("unknown", reason, "required package input is missing")
    except QueryError as exc:
        return gate("unknown", exc.reason, exc.detail)
    except (OSError, ValueError, KeyError, TypeError, ValidationError) as exc:
        return gate("unknown", "package_corrupt", str(exc))
    if pkg_ref(pkg) != response["package"]:
        return gate("unknown", "package_corrupt", "package reference mismatch")

    try:
        release = read_json(inputs / "release.json")
        snapshot = read_json(inputs / "snapshot.json")
        validate_shape(release, "KnowledgeRelease")
        validate_shape(snapshot, "AssessmentSnapshot")
    except (OSError, ValueError, ValidationError) as exc:
        return gate("unknown", "snapshot_unavailable", str(exc))
    if (
        release["package"] != pkg_ref(pkg)
        or release["format_version"] != pkg["manifest"]["format_version"]
        or release["structure_profile"] != PROFILE
        or (release["id"], digest(release)) != (snapshot["release_ref"], snapshot["release_fingerprint"])
        or (snapshot["id"], digest(snapshot)) != (arguments["snapshot_ref"], arguments["snapshot_fingerprint"])
        or target != snapshot["target"]
    ):
        return gate("conflict", "snapshot_mismatch", "snapshot, target or release identity does not match request")
    profile = arguments["assessment_profile"]
    config = snapshot["configuration"]
    if profile == "adc_sampling":
        shape, peripheral_class, layout = "AdcConfiguration", "adc", ADC_SAMPLING_LAYOUT
    elif profile == "pin_routing":
        shape, peripheral_class, layout = "PinRoutingConfiguration", "usart", PIN_ROUTING_LAYOUT
        if "transfer" in config:
            shape = "UsartConfiguration"
    else:
        shape, peripheral_class, layout = "UsartConfiguration", "usart", CHECK_LAYOUT
    try:
        validate_shape(config, shape)
    except ValidationError:
        return gate("conflict", "snapshot_mismatch", "configuration does not match assessment profile")
    peripheral = peripherals.get(peripheral_class)
    if peripheral is None:
        return gate("unknown", "assessment_feature_not_covered", f"missing {peripheral_class} section")
    data.update(release_ref=release["id"], release_fingerprint=digest(release), ruleset_ref=release["ruleset_ref"])

    devices = [
        item for item in system["devices"]
        if item["native_part_number"] == target["part"] and item["package_definition_ref"] == target["package_definition_id"]
        and applies(scopes[item["scope_ref"]], target)
    ]
    instances = [
        item for item in peripheral["instances"] if item["id"] == target["instance"]
        and item["review_status"] == "source_checked" and applies(scopes[item["scope_ref"]], target)
    ]
    package_def = indexed(system["package_definitions"]).get(target["package_definition_id"])
    covered_package = package_def and applies(scopes[package_def["scope_ref"]], target)
    if len(devices) != 1 or len(instances) != 1 or not covered_package:
        return gate("unknown", "scope_not_covered", "device, package or instance is outside declared coverage")

    try:
        ruleset, rules = load_rules(inputs, release, layout)
        for rule in rules.values():
            require_keys([rule["scope_ref"]], scopes, rule["id"])
            for evidence in rule["evidence_refs"]:
                if evidence["kind"] != "knowledge" or evidence["ref"] not in pkg["evidence"]["evidence"]:
                    raise ValueError(f'missing hardware evidence for rule {rule["id"]}')
    except QueryError as exc:
        return gate("unknown", exc.reason, exc.detail)
    except (OSError, ValueError, KeyError, ValidationError) as exc:
        return gate("unknown", "ruleset_unavailable", str(exc))
    data.update(scope_id=devices[0]["scope_ref"], implementation_registry_ref=ruleset["implementation_registry_ref"])
    ctx = {
        "directory": inputs, "pkg": pkg, "system": system, "peripheral": peripheral, "scopes": scopes, "target": target,
        "release": release, "snapshot": snapshot, "config": snapshot["configuration"],
        "device": devices[0], "instance": instances[0], "resources": peripheral["resources"][target["instance"]],
        "ruleset": ruleset, "rules": {}, "derivations": data["derivations"],
    }
    ctx["facts"], ctx["conflicts"] = active_facts(ctx)
    for spec in ruleset["checks"]:
        dimension = spec["dimension"]
        if dimension == "sdk" and data["assessment_profile"] != "sdk_mapping":
            continue
        if dimension == "hardware" and SCOPES.index(spec["scope"]) > SCOPES.index(data["assessment_scope"]):
            continue
        check_id = spec["id"]
        rule = rules[spec["rule_ref"]]
        ctx["rules"][check_id] = rule
        condition = rules.get(spec.get("applicability_rule_ref"))
        enabled = applicable(ctx, condition["implementation_id"]) if condition else True
        if not applies(scopes[rule["scope_ref"]], target):
            check = result(check_id, "unknown", reason="required_check_unavailable")
        elif condition and (not applies(scopes[condition["scope_ref"]], target) or enabled is None):
            check = result(check_id, "unknown", reason="required_check_unavailable")
        elif not enabled:
            check = result(check_id, "not_applicable", details={"basis": condition["id"]},
                           evidence=condition["evidence_refs"])
        else:
            try:
                check = CHECK_FUNCTIONS[rule["implementation_id"]](ctx, check_id)
            except (KeyError, ValueError, StopIteration) as exc:
                check = result(check_id, "unknown", reason="required_check_unavailable",
                               details={"detail": str(exc)})
        check["dimension"] = dimension
        if dimension == "hardware":
            check["scope"] = spec["scope"]
        data["checks"].append(check)
    return finish()


def joint(directory, request, response, inputs=None):
    try:
        validate_shape(response, "ConfigAssessmentResponse")
        expected = assessment(directory, request, inputs)
        if response != expected:
            return {"valid": False, "errors": ["receipt does not match replay against fixed inputs"]}
    except (ValidationError, ValueError) as exc:
        return {"valid": False, "errors": [str(exc)]}
    return {"valid": True, "errors": []}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    for operation in ("config_assessment", "joint"):
        command = commands.add_parser(operation)
        command.add_argument("asset_directory", type=Path)
        command.add_argument("request", type=Path)
        command.add_argument("--inputs", type=Path, help="directory holding the release, snapshot and ruleset")
        if operation == "joint":
            command.add_argument("response", type=Path)
    args = parser.parse_args()
    try:
        request = read_json(args.request)
        output = (joint(args.asset_directory, request, read_json(args.response), args.inputs)
                  if args.operation == "joint" else assessment(args.asset_directory, request, args.inputs))
    except (OSError, ValueError) as exc:
        output = protocol_error("invalid_request", str(exc))
    sys.stdout.reconfigure(encoding="utf-8")
    print(canonical(output), end="")
    if "error" in output:
        return 2
    return 0 if output.get("valid", output.get("status") == "known") else 1


if __name__ == "__main__":
    sys.exit(main())
