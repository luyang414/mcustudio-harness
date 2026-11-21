"""Fixed entry point for the local read-only knowledge query adapter.

The Harness Host owns protocol wrapping, the request identity, the resolved
knowledge assets and the context record.  It starts this entry with one fixed
argument vector (no extra arguments) and writes one host invocation as JSON to
stdin::

    {"contract": "mcu-kb-local-query/0.1",
     "request": <mcu-kb-local-query/0.1 LocalQueryRequest>,
     "host": {<resolved assets and context>}}

stdout carries exactly one contract receipt (``ContextResponse``,
``FactsResponse``, ``AssessResponse``, ``EvidenceResponse`` or
``ErrorResponse``).  stderr carries diagnostics.  Exit codes:

* 0 - a contract receipt was issued, including receipts whose inner result is
  ``unknown``, ``conflict`` or ``unsupported``;
* 2 - protocol or request error (invalid request, bad handle, bad cursor,
  out-of-scope evidence, missing assessment input);
* 3 - execution or asset error (package/ruleset unavailable or corrupt,
  executor failure, unverifiable receipt).

The adapter only reads local files.  The model never supplies a path: paths,
the package identity and the base snapshot arrive in the host envelope, which
is not part of the model-facing request.
"""
from __future__ import annotations

from contextlib import contextmanager
from fractions import Fraction
import hashlib
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
KNOWLEDGE = HERE.parent
TOOLS = KNOWLEDGE / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import kbq_assessment as engine  # noqa: E402
from kbq import QueryError  # noqa: E402
from kb_series_package import FORMAT as SERIES_FORMAT, SeriesPackage  # noqa: E402
from schema_registry import SchemaRegistry, FIELD_SCHEMA  # noqa: E402

CONTRACT = "mcu-kb-local-query/0.1"
QUERY_CONTRACT = "mcu-kb-query/0.3"
ENGINE_VERSION = "0.1.0"

MAX_REQUEST_BYTES = 64 * 1024
MAX_RECEIPT_BYTES = 256 * 1024
MAX_INVOCATION_BYTES = 2 * 1024 * 1024
MAX_DEPTH = 16
MAX_COLLECTION = 128
DEFAULT_PAGE_LIMIT = 24

SECTIONS = ("capabilities", "pins", "resources", "clocks")
OPERATIONS = ("context", "facts", "assess", "evidence")
PROFILES = ("hardware_config", "sdk_mapping", "pin_routing", "adc_sampling")
PROFILE_CLASS = {
    "hardware_config": "usart",
    "sdk_mapping": "usart",
    "pin_routing": "usart",
    "adc_sampling": "adc",
}
ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,159}$"
CONTEXT_REF_PATTERN = r"^ctx_[a-f0-9]{32}$"
CURSOR_PATTERN = r"^page_[a-f0-9]{32}$"
SNAPSHOT_REF_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,159}$"

PROTOCOL_ERRORS = {
    "invalid_request", "context_unavailable", "context_stale", "target_ambiguous",
    "target_out_of_scope", "instance_out_of_scope", "assessment_input_missing",
    "assessment_profile_unavailable", "cursor_invalid", "evidence_out_of_scope",
}
EXECUTION_ERRORS = {
    "package_unavailable", "package_corrupt", "package_incompatible",
    "execution_profile_unavailable", "cancelled", "timeout", "query_failed",
    "result_invalid",
}


class Failure(Exception):
    """A classified adapter failure that becomes an outer protocol receipt."""

    def __init__(self, code: str, detail: str, *, missing_inputs: list[str] | None = None):
        super().__init__(detail)
        self.code = code
        self.detail = detail
        self.missing_inputs = missing_inputs or []

    @property
    def exit_code(self) -> int:
        if self.code in PROTOCOL_ERRORS:
            return 2
        return 3


def canonical(value) -> str:
    return engine.canonical(value)


def digest(value) -> str:
    return engine.digest(value)


def file_digest(path: Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def diagnose(code: str, detail: str) -> None:
    line = detail.replace("\r", " ").replace("\n", " ")[:2000]
    sys.stderr.write(f"kb-local-query: {code}: {line}\n")


def fail(code: str, detail: str, *, missing_inputs: list[str] | None = None):
    raise Failure(code, detail, missing_inputs=missing_inputs)


# ---------------------------------------------------------------------------
# Request and host envelope validation
# ---------------------------------------------------------------------------

def json_depth(value) -> int:
    if isinstance(value, dict):
        return 1 + max((json_depth(item) for item in value.values()), default=0)
    if isinstance(value, list):
        return 1 + max((json_depth(item) for item in value), default=0)
    return 1


def collection_sizes(value):
    if isinstance(value, dict):
        yield len(value)
        for item in value.values():
            yield from collection_sizes(item)
    elif isinstance(value, list):
        yield len(value)
        for item in value:
            yield from collection_sizes(item)


def check_request_limits(request: dict) -> None:
    raw = canonical(request).encode("utf-8")
    if len(raw) > MAX_REQUEST_BYTES:
        fail("invalid_request", f"request is {len(raw)} bytes; limit is {MAX_REQUEST_BYTES} bytes")
    depth = json_depth(request)
    if depth > MAX_DEPTH:
        fail("invalid_request", f"request nesting depth is {depth}; limit is {MAX_DEPTH}")
    largest = max(collection_sizes(request), default=0)
    if largest > MAX_COLLECTION:
        fail("invalid_request", f"request collection has {largest} items; limit is {MAX_COLLECTION}")


def safe_request_id(request) -> str:
    if isinstance(request, dict):
        value = request.get("request_id")
        if isinstance(value, str) and len(value) <= 160 and re_match(ID_PATTERN, value):
            return value
    return "invalid-request"


def safe_operation(request) -> str | None:
    if isinstance(request, dict):
        arguments = request.get("arguments")
        if isinstance(arguments, dict) and arguments.get("operation") in OPERATIONS:
            return arguments["operation"]
    return None


def re_match(pattern: str, value: str) -> bool:
    return re.fullmatch(pattern, value) is not None


def error_receipt(request_id: str, operation: str | None, code: str, detail: str,
                  missing_inputs: list[str] | None = None) -> dict:
    error = {"code": code, "detail": detail[:1000]}
    if missing_inputs:
        error["missing_inputs"] = list(dict.fromkeys(missing_inputs))[:16]
    receipt = {"contract": CONTRACT, "request_id": request_id, "error": error}
    if operation:
        receipt["operation"] = operation
    return receipt


def parse_invocation(raw: bytes) -> dict:
    try:
        document = engine.parse_json(raw)
    except (ValueError, UnicodeDecodeError) as exc:
        fail("invalid_request", f"host invocation is not valid JSON: {exc}")
    if not isinstance(document, dict):
        fail("invalid_request", "host invocation must be a JSON object")
    unknown = set(document) - {"contract", "request", "host"}
    if unknown:
        fail("invalid_request", f"host invocation has unknown fields: {sorted(unknown)}")
    if document.get("contract") != CONTRACT:
        fail("invalid_request", f"host invocation contract must be {CONTRACT}")
    if "request" not in document:
        fail("invalid_request", "host invocation is missing request")
    if "host" not in document:
        fail("invalid_request", "host invocation is missing host")
    return document


def validate_request(value, registry: SchemaRegistry) -> dict:
    if not isinstance(value, dict):
        fail("invalid_request", "request must be a JSON object")
    if value.get("contract") != CONTRACT:
        fail("invalid_request", f"request contract must be {CONTRACT}")
    check_request_limits(value)
    errors = registry.errors(value, "LocalQueryRequest")
    if errors:
        fail("invalid_request", "request schema: " + errors[0])
    return value


def require_object(value, label: str, allowed: set[str], *, required: set[str] = frozenset()) -> dict:
    if not isinstance(value, dict):
        fail("invalid_request", f"{label} must be an object")
    unknown = set(value) - allowed
    if unknown:
        fail("invalid_request", f"{label} has unknown fields: {sorted(unknown)}")
    missing = required - set(value)
    if missing:
        fail("invalid_request", f"{label} is missing fields: {sorted(missing)}")
    return value


def require_id(value, label: str, pattern: str = ID_PATTERN) -> str:
    if not isinstance(value, str) or not re_match(pattern, value):
        fail("invalid_request", f"{label} is not a valid identifier")
    return value


def load_host(host) -> dict:
    host = require_object(host, "host", {
        "context", "assets", "cursors", "originals", "evidence_catalog",
        "executor", "proposal_snapshot_id", "timeout_s",
    }, required={"context", "assets"})
    if not isinstance(host["assets"], list):
        fail("invalid_request", "host.assets must be an array")
    for asset in host["assets"]:
        if not isinstance(asset, dict):
            fail("invalid_request", "host.assets entries must be objects")
        unknown = set(asset) - {"kind", "ref", "directory", "path"}
        if unknown:
            fail("invalid_request", f"host asset has unknown fields: {sorted(unknown)}")
        if asset.get("kind") not in ("hardware", "ruleset", "sdk_binding"):
            fail("invalid_request", "host asset kind must be hardware, ruleset or sdk_binding")
        if "ref" not in asset:
            fail("invalid_request", "host asset is missing ref")
        has_directory = isinstance(asset.get("directory"), str) and asset["directory"]
        has_path = isinstance(asset.get("path"), str) and asset["path"]
        if asset["kind"] == "hardware" and not has_directory:
            fail("invalid_request", "hardware asset needs a directory")
        if asset["kind"] != "hardware" and not has_path:
            fail("invalid_request", f"{asset['kind']} asset needs a path")
    cursors = host.get("cursors", {})
    if not isinstance(cursors, dict):
        fail("invalid_request", "host.cursors must be an object")
    originals = host.get("originals", {})
    if not isinstance(originals, dict):
        fail("invalid_request", "host.originals must be an object")
    catalog = host.get("evidence_catalog", [])
    if not isinstance(catalog, list):
        fail("invalid_request", "host.evidence_catalog must be an array")
    executor = host.get("executor")
    if executor is not None:
        require_object(executor, "host.executor", {"path", "python"}, required={"path"})
    timeout = host.get("timeout_s", 30)
    if isinstance(timeout, bool) or not isinstance(timeout, int) or not 1 <= timeout <= 600:
        fail("invalid_request", "host.timeout_s must be an integer between 1 and 600")
    return host


# ---------------------------------------------------------------------------
# Resolved binding and assets
# ---------------------------------------------------------------------------

def validate_release(release, registry: SchemaRegistry) -> dict:
    errors = registry.errors(release, "KnowledgeRelease", FIELD_SCHEMA)
    if errors:
        fail("invalid_request", "host.context.release schema: " + errors[0])
    if release.get("query_contract") != QUERY_CONTRACT:
        fail("invalid_request", f"release query_contract must be {QUERY_CONTRACT}")
    return release


def validate_base_snapshot(base, registry: SchemaRegistry) -> dict:
    base = require_object(
        base, "host.context.base_snapshot",
        {"id", "content_fingerprint", "clock_inputs", "board_inputs", "project_resources"},
        required={"id", "content_fingerprint"},
    )
    require_id(base["id"], "base_snapshot.id", SNAPSHOT_REF_PATTERN)
    if not isinstance(base["content_fingerprint"], str):
        fail("invalid_request", "base_snapshot.content_fingerprint must be a string")
    if "clock_inputs" in base:
        errors = registry.errors(base["clock_inputs"], "ClockInputs", FIELD_SCHEMA)
        if errors:
            fail("invalid_request", "host.context.base_snapshot.clock_inputs: " + errors[0])
    if "board_inputs" in base:
        errors = registry.errors(base["board_inputs"], "BoardInputs", FIELD_SCHEMA)
        if errors:
            fail("invalid_request", "host.context.base_snapshot.board_inputs: " + errors[0])
    if "project_resources" in base:
        errors = registry.errors(base["project_resources"], "ProjectResources", FIELD_SCHEMA)
        if errors:
            fail("invalid_request", "host.context.base_snapshot.project_resources: " + errors[0])
    content = {key: value for key, value in base.items() if key != "content_fingerprint"}
    if digest(content) != base["content_fingerprint"]:
        fail("invalid_request", "host.context.base_snapshot fingerprint does not match its content")
    return base


def find_asset(host: dict, kind: str, ref: dict):
    matches = [asset for asset in host["assets"]
               if asset["kind"] == kind and asset["ref"] == ref]
    if len(matches) > 1:
        fail("target_ambiguous", f"host supplies more than one {kind} asset for {ref.get('id')}")
    return matches[0] if matches else None


def series_call(function, *args):
    try:
        return function(*args)
    except QueryError as exc:
        code = exc.reason if exc.reason in EXECUTION_ERRORS else "package_corrupt"
        fail(code, exc.detail)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, engine.ValidationError) as exc:
        fail("package_corrupt", f"series package rejected: {exc}")


def load_hardware_asset(asset: dict) -> tuple[dict, dict, dict, dict]:
    directory = Path(asset["directory"])
    package = directory / "hardware" if (directory / "hardware" / "manifest.json").is_file() else directory
    if not (package / "manifest.json").is_file():
        fail("package_unavailable", f"hardware package directory is not readable: {directory}")
    try:
        return engine.load_hardware(package)
    except FileNotFoundError as exc:
        fail("package_unavailable", f"hardware package is missing a file: {exc.filename}")
    except QueryError as exc:
        code = exc.reason if exc.reason in EXECUTION_ERRORS else "package_corrupt"
        fail(code, f"hardware package rejected: {exc.reason}: {exc.detail}")
    except (OSError, ValueError, KeyError, TypeError, engine.ValidationError) as exc:
        fail("package_corrupt", f"hardware package rejected: {type(exc).__name__}: {exc}")
    raise AssertionError("unreachable")


def load_ruleset_asset(asset: dict, ref: dict) -> dict:
    path = Path(asset["path"])
    if not path.is_file():
        fail("package_unavailable", f"ruleset asset is not readable: {path}")
    try:
        ruleset = engine.read_json(path)
    except (OSError, ValueError) as exc:
        fail("package_corrupt", f"ruleset asset is not valid JSON: {exc}")
    try:
        engine.validate_shape(ruleset, "RuleSet")
    except (ValueError, engine.ValidationError) as exc:
        fail("package_corrupt", f"ruleset asset schema: {exc}")
    if engine.asset_ref(ruleset) != ref:
        fail("package_corrupt", "ruleset asset identity does not match release.ruleset_ref")
    if engine.digest(engine.asset_content(ruleset)) != ruleset.get("content_fingerprint"):
        fail("package_corrupt", "ruleset content fingerprint does not match its bytes")
    return ruleset


def load_sdk_asset(asset: dict, ref: dict) -> dict:
    path = Path(asset["path"])
    if not path.is_file():
        fail("package_unavailable", f"sdk binding asset is not readable: {path}")
    try:
        binding = engine.read_json(path)
    except (OSError, ValueError) as exc:
        fail("package_corrupt", f"sdk binding asset is not valid JSON: {exc}")
    try:
        engine.validate_shape(binding, "SdkBindingAsset")
    except (ValueError, engine.ValidationError) as exc:
        fail("package_corrupt", f"sdk binding asset schema: {exc}")
    if engine.asset_ref(binding) != ref:
        fail("package_corrupt", "sdk binding asset identity does not match release.sdk_binding_ref")
    if engine.digest(engine.asset_content(binding)) != binding.get("content_fingerprint"):
        fail("package_corrupt", "sdk binding fingerprint does not match its bytes")
    return binding


def validate_binding(context, registry: SchemaRegistry) -> dict:
    context = require_object(context, "host.context", {
        "context_ref", "source", "target", "assessment_profile", "release",
        "project_revision", "base_snapshot", "sections", "defaults",
        "issued_evidence_refs", "stale",
    }, required={"context_ref", "source", "target", "assessment_profile", "release", "base_snapshot"})
    require_id(context["context_ref"], "host.context.context_ref", CONTEXT_REF_PATTERN)
    if context["source"] not in ("project", "catalog"):
        fail("invalid_request", "host.context.source must be project or catalog")
    if context["assessment_profile"] not in PROFILES:
        fail("invalid_request", "host.context.assessment_profile is not a known profile")
    target = require_object(
        context["target"], "host.context.target",
        {"vendor", "family", "part", "package_definition_id", "instance", "silicon_revision"},
        required={"vendor", "family", "part", "package_definition_id", "instance"},
    )
    errors = registry.errors(target, "Target", FIELD_SCHEMA)
    if errors:
        fail("invalid_request", "host.context.target schema: " + errors[0])
    sections = context.get("sections", list(SECTIONS))
    if (not isinstance(sections, list) or not sections
            or any(item not in SECTIONS for item in sections) or len(set(sections)) != len(sections)):
        fail("invalid_request", "host.context.sections must be a non-empty subset of the four sections")
    context["sections"] = sections
    if context["source"] == "project":
        if "project_revision" not in context:
            fail("invalid_request", "project context requires host.context.project_revision")
        require_id(context["project_revision"], "host.context.project_revision", SNAPSHOT_REF_PATTERN)
    else:
        if "project_revision" in context:
            fail("invalid_request", "catalog context must not carry project_revision")
    if "stale" in context and not isinstance(context["stale"], bool):
        fail("invalid_request", "host.context.stale must be a boolean")
    defaults = context.get("defaults", {})
    if not isinstance(defaults, dict) or set(defaults) - {"max_abs_baud_error_ppm", "baud_tolerance_source_ref"}:
        fail("invalid_request", "host.context.defaults has unknown fields")
    if "max_abs_baud_error_ppm" in defaults:
        value = defaults["max_abs_baud_error_ppm"]
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            fail("invalid_request", "defaults.max_abs_baud_error_ppm must be a non-negative integer")
    if "baud_tolerance_source_ref" in defaults:
        require_id(defaults["baud_tolerance_source_ref"], "defaults.baud_tolerance_source_ref",
                   SNAPSHOT_REF_PATTERN)
    issued = context.get("issued_evidence_refs", [])
    if not isinstance(issued, list):
        fail("invalid_request", "host.context.issued_evidence_refs must be an array")
    for ref in issued:
        errors = registry.errors(ref, "EvidenceRef", FIELD_SCHEMA)
        if errors:
            fail("invalid_request", "host.context.issued_evidence_refs entry: " + errors[0])
    return context


def resolve_binding(host: dict, registry: SchemaRegistry) -> dict:
    binding = validate_binding(host["context"], registry)
    release = validate_release(binding["release"], registry)
    base = validate_base_snapshot(binding["base_snapshot"], registry)
    hardware = find_asset(host, "hardware", release["package"])
    if hardware is None:
        fail("package_unavailable", "host does not supply the hardware package named by release.package")
    series = None
    if release["format_version"] == SERIES_FORMAT:
        series = series_call(SeriesPackage, hardware["directory"], release, base.get("clock_inputs"))
        pkg, system, peripherals, scopes = series.hardware
    else:
        pkg, system, peripherals, scopes = load_hardware_asset(hardware)
    actual = engine.pkg_ref(pkg)
    if actual != release["package"]:
        fail("package_corrupt",
             f"hardware package identity {actual['id']}@{actual['version']} does not match release.package")
    manifest = pkg["manifest"]
    if release["format_version"] != manifest["format_version"]:
        fail("package_incompatible", "release format_version does not match the hardware package")
    if release["structure_profile"] != manifest["structure_profile"]:
        fail("package_incompatible", "release structure_profile does not match the hardware package")
    if release["query_contract"] != manifest["query_contract"]:
        fail("package_incompatible", "release query_contract does not match the hardware package")
    profile = binding["assessment_profile"]
    peripheral = peripherals.get(PROFILE_CLASS[profile])
    if peripheral is None:
        fail("assessment_profile_unavailable",
             f"profile {profile} needs a {PROFILE_CLASS[profile]} section that the package does not provide")
    target = binding["target"]
    devices = [
        item for item in system["devices"]
        if item["native_part_number"] == target["part"]
        and item["package_definition_ref"] == target["package_definition_id"]
        and engine.applies(scopes[item["scope_ref"]], target)
    ]
    instances = [
        item for item in peripheral["instances"]
        if item["id"] == target["instance"]
        and engine.applies(scopes[item["scope_ref"]], target)
    ]
    if len(devices) != 1 or len(instances) != 1:
        fail("target_out_of_scope",
             "device, package or instance is outside the package's declared coverage")
    if series is not None:
        series_call(series.descriptor, "ruleset", release["ruleset_ref"], target)
        sdk_ref = release.get("sdk_binding_ref")
        if ("sdk_ref" in release) != (sdk_ref is not None):
            fail("invalid_request", "series release must supply sdk_ref and sdk_binding_ref together")
        if sdk_ref is not None:
            descriptor = series_call(series.descriptor, "sdk_binding", sdk_ref, target)
            series_call(series.sdk_source, descriptor, {key: sdk_ref[key] for key in ("id", "version")}, target)
    return {
        "binding": binding,
        "release": release,
        "base": base,
        "target": target,
        "device": devices[0],
        "instance": instances[0],
        "scope_id": devices[0]["scope_ref"],
        "pkg": pkg,
        "system": system,
        "peripherals": peripherals,
        "peripheral": peripheral,
        "scopes": scopes,
        "hardware_asset": hardware,
        "series": series,
    }


def require_live_context(request: dict, resolved: dict) -> None:
    binding = resolved["binding"]
    if request["arguments"]["context_ref"] != binding["context_ref"]:
        fail("context_unavailable", "request context_ref is not registered with this host invocation")
    if binding.get("stale"):
        fail("context_stale", "the bound context was invalidated by a project switch or snapshot change")


# ---------------------------------------------------------------------------
# Execution profile
# ---------------------------------------------------------------------------

def execution_profile() -> dict:
    registry = engine.registry_ref()
    build = digest({
        "entry": file_digest(Path(__file__).resolve()),
        "series_adapter": file_digest(Path(__file__).with_name("kb_series_package.py")),
        "registry": registry,
        "contract": CONTRACT,
    })
    try:
        from importlib.metadata import version
        jsonschema_version = version("jsonschema")
    except Exception:  # pragma: no cover - diagnostic only
        jsonschema_version = "unknown"
    runtime = digest({
        "python": sys.version,
        "implementation": platform.python_implementation(),
        "platform": sys.platform,
        "jsonschema": jsonschema_version,
    })
    return {
        "engine_version": ENGINE_VERSION,
        "engine_build_fingerprint": build,
        "implementation_registry_ref": registry,
        "interpreter_version": platform.python_version(),
        "runtime_fingerprint": runtime,
    }


# ---------------------------------------------------------------------------
# context
# ---------------------------------------------------------------------------

def operation_context(request: dict, host: dict, resolved: dict) -> dict:
    arguments = request["arguments"]
    binding = resolved["binding"]
    if arguments["source"] != binding["source"]:
        fail("context_unavailable", "request source does not match the host binding")
    profile = arguments.get("assessment_profile", "hardware_config")
    if profile != binding["assessment_profile"]:
        fail("assessment_profile_unavailable",
             f"host context is fixed to {binding['assessment_profile']}; request another profile")
    target = resolved["target"]
    if binding["source"] == "catalog":
        requested = arguments["target"]
        for key in ("vendor", "family", "part", "package_definition_id", "silicon_revision"):
            if key in requested and requested[key] != target.get(key):
                fail("target_out_of_scope", f"request target.{key} is not the host-resolved target")
        if arguments["hardware_ref"] != resolved["release"]["package"]:
            fail("package_unavailable", "request hardware_ref is not the release package")
    else:
        hint = arguments.get("target_hint")
        if hint is not None:
            for key in ("vendor", "family", "part", "package_definition_id", "silicon_revision"):
                if key in hint and hint[key] != target.get(key):
                    fail("target_out_of_scope", f"target_hint.{key} is not the host-resolved target")
    public_target = {key: target[key] for key in
                     ("vendor", "family", "part", "package_definition_id", "silicon_revision")
                     if key in target}
    data = {
        "context_ref": binding["context_ref"],
        "source": binding["source"],
        "target": public_target,
        "assessment_profile": binding["assessment_profile"],
        "release": resolved["release"],
        "context_snapshot_ref": {
            "id": resolved["base"]["id"],
            "content_fingerprint": resolved["base"]["content_fingerprint"],
        },
        "scope_id": resolved["scope_id"],
        "sections": binding["sections"],
        "execution_profile": execution_profile(),
    }
    if binding["source"] == "project":
        data["project_revision"] = binding["project_revision"]
    return {
        "contract": CONTRACT,
        "request_id": request["request_id"],
        "operation": "context",
        "data": data,
    }


# ---------------------------------------------------------------------------
# facts
# ---------------------------------------------------------------------------

def knowledge_refs(records) -> list:
    return [{"kind": "knowledge", "ref": ref}
            for record in records for ref in record.get("evidence_refs", [])]


def dedupe_evidence(refs) -> list:
    seen, result = set(), []
    for ref in refs:
        key = (ref.get("kind"), ref.get("ref"))
        if key in seen:
            continue
        seen.add(key)
        result.append({"kind": ref["kind"], "ref": ref["ref"]})
    return result


def empty_projection(section: str) -> dict:
    if section == "capabilities":
        return {"section": "capabilities", "items": []}
    if section == "pins":
        return {"section": "pins", "pads": [], "routes": [], "selectors": [], "pad_bonds": []}
    if section == "resources":
        return {"section": "resources", "resources": {"routes": [], "dma_requests": []},
                "irqs": [], "dma_requests": [], "dma_bindings": [], "selectors": []}
    return {"section": "clocks", "nodes": [], "edges": [], "gates": [], "selectors": [],
            "active_path": {"status": "unknown", "reason": "clock_path_incomplete",
                            "node_refs": [], "edge_refs": []}}


def project_capabilities(resolved: dict) -> tuple[dict, str, str | None, list]:
    peripheral, target = resolved["peripheral"], resolved["target"]
    instance = resolved["target"]["instance"]
    items = [
        record for record in peripheral["capabilities"]
        if instance in record["instance_refs"]
        and engine.applies(resolved["scopes"][record["scope_ref"]], target)
    ]
    items.sort(key=lambda item: item["id"])
    fields = {"section": "capabilities", "items": items}
    if not items:
        return fields, "unknown", "assessment_feature_not_covered", []
    return fields, "known", None, []


def project_pins(resolved: dict) -> tuple[dict, str, str | None, list]:
    system, target = resolved["system"], resolved["target"]
    resources = resolved["peripheral"]["resources"][target["instance"]]
    route_index = {record["id"]: record for record in system["routes"]}
    routes = [route_index[ref] for ref in resources["routes"] if ref in route_index]
    routes = [record for record in routes if engine.applies(resolved["scopes"][record["scope_ref"]], target)]
    fields = {"section": "pins", "pads": [], "routes": routes, "selectors": [], "pad_bonds": []}
    if not routes:
        return fields, "unknown", "route_not_covered", []
    pad_index = {record["id"]: record for record in system["pads"]}
    missing = [route["pad_ref"] for route in routes if route["pad_ref"] not in pad_index]
    if missing:
        return fields, "unknown", "field_not_covered", [f"gap.pad.{ref}" for ref in missing]
    pads = sorted({route["pad_ref"] for route in routes})
    fields["pads"] = [pad_index[ref] for ref in pads]
    selector_index = {record["id"]: record for record in system["selectors"]}
    selectors = sorted({ref for route in routes for ref in route["requires"]})
    missing_selectors = [ref for ref in selectors if ref not in selector_index]
    if missing_selectors:
        return fields, "unknown", "field_not_covered", [f"gap.selector.{ref}" for ref in missing_selectors]
    fields["selectors"] = [selector_index[ref] for ref in selectors]
    bonds = [
        record for record in system["pad_bonds"]
        if record["package_definition_ref"] == target["package_definition_id"]
        and record.get("pad_ref") in pads
    ]
    bonds.sort(key=lambda item: item["position"])
    fields["pad_bonds"] = bonds
    gaps = [] if len(bonds) == len(pads) else ["package_pin_missing"]
    # 候选路由仍可作为“结构上找到”的引脚事实返回，但必须保留证据缺口：
    # 不能把 route.review_status=candidate 当成已核对路由。
    for route in routes:
        gap = route.get("evidence_gap")
        if route.get("review_status") == "candidate" and not gap:
            gap = "route_evidence_pending"
        if gap and gap not in gaps:
            gaps.append(gap)
    return fields, "known", None, gaps


def project_resources(resolved: dict) -> tuple[dict, str, str | None, list]:
    system, target = resolved["system"], resolved["target"]
    peripheral = resolved["peripheral"]
    instance = target["instance"]
    resources = peripheral["resources"].get(instance)
    if not resources:
        return ({"section": "resources", "resources": {"routes": [], "dma_requests": []},
                 "irqs": [], "dma_requests": [], "dma_bindings": [], "selectors": []},
                "unknown", "resources_not_covered", [])
    irq_index = {record["id"]: record for record in system["irqs"]}
    irqs = [irq_index[ref] for ref in [resources.get("irq")] if ref in irq_index]
    request_index = {record["id"]: record for record in system.get("dma_requests", [])}
    dma_requests = [request_index[ref] for ref in resources["dma_requests"] if ref in request_index]
    request_ids = {record["id"] for record in dma_requests}
    bindings = [record for record in system.get("dma_bindings", [])
                if record["request_ref"] in request_ids]
    bindings.sort(key=lambda item: item["id"])
    selector_index = {record["id"]: record for record in system["selectors"]}
    route_index = {record["id"]: record for record in system["routes"]}
    selector_refs = sorted({ref for ref in resources["routes"] for ref in route_index.get(ref, {}).get("requires", {})}
                           | {record["selector_ref"] for record in bindings if record.get("selector_ref")})
    selectors = [selector_index[ref] for ref in selector_refs if ref in selector_index]
    fields = {"section": "resources", "resources": resources, "irqs": irqs,
              "dma_requests": dma_requests, "dma_bindings": bindings, "selectors": selectors}
    base_resources = resolved["base"].get("project_resources")
    if base_resources is not None:
        fields["project_resources"] = base_resources
    missing = [ref for ref in [resources.get("irq")] if ref and ref not in irq_index]
    missing += [ref for ref in resources["dma_requests"] if ref not in request_index]
    gaps = [f"gap.resource.{ref}" for ref in missing]
    return fields, "known", None, gaps


def clock_inputs(resolved: dict):
    return resolved["base"].get("clock_inputs")


def project_clocks(resolved: dict) -> tuple[dict, str, str | None, list]:
    system, target = resolved["system"], resolved["target"]
    resources = resolved["peripheral"]["resources"][target["instance"]]
    node_index = {record["id"]: record for record in system["clock_nodes"]}
    edge_index = {record["id"]: record for record in system["clock_edges"]}
    selector_index = {record["id"]: record for record in system["selectors"]}
    input_ref = resources.get("clock_input_ref")
    snapshot = clock_inputs(resolved)
    active_path = None
    missing_refs: list[str] = []
    status, reason = "unknown", "clock_path_incomplete"
    if input_ref is not None:
        context = {
            "pkg": resolved["pkg"],
            "system": system,
            "scopes": resolved["scopes"],
            "target": target,
            "snapshot": {"clock_inputs": snapshot} if snapshot else {},
            "resources": resources,
            "config": {},
            "derivations": [],
        }
        try:
            context["facts"], context["conflicts"] = engine.active_facts(context)
            check = engine.check_clock(context, "clock")
            if (resolved["series"] is not None and check["outcome"] == "pass"
                    and not resolved["series"].clock_within_limits(target, resolved["peripheral"]["class"])):
                check = {"outcome": "unknown", "reason": "clock_path_incomplete"}
        except (KeyError, ValueError, StopIteration) as exc:
            check = {"outcome": "unknown", "reason": "clock_path_incomplete",
                     "details": {"detail": str(exc)}}
        details = check.get("details") or {}
        if check["outcome"] == "pass":
            status, reason = "known", None
            active_path = {
                "status": "known",
                "node_refs": list(details.get("path") or []),
                "edge_refs": list(details.get("edges") or []),
                "frequency_hz": frequency_value(details.get("freq_hz")),
            }
        else:
            status = "conflict" if check["outcome"] == "conflict" else "unknown"
            reason = check.get("reason") or "clock_path_incomplete"
            active_path = {
                "status": status if status in ("unknown", "conflict") else "unknown",
                "reason": reason,
                "node_refs": list(details.get("path") or ([input_ref] if input_ref else [])),
                "edge_refs": list(details.get("edges") or []),
            }
            for item in details.get("missing") or []:
                if isinstance(item, dict) and isinstance(item.get("selector_ref"), str):
                    missing_refs.append(item["selector_ref"])
            missing_refs.extend(details.get("missing_selector_refs") or [])
            if missing_refs:
                active_path["missing_selector_refs"] = list(dict.fromkeys(missing_refs))
    else:
        active_path = {"status": "unknown", "reason": "clock_path_incomplete",
                       "node_refs": [], "edge_refs": []}
    node_refs = list(active_path.get("node_refs") or [])
    edge_refs = list(active_path.get("edge_refs") or [])
    nodes = [node_index[ref] for ref in dict.fromkeys(node_refs) if ref in node_index]
    edges = [edge_index[ref] for ref in dict.fromkeys(edge_refs) if ref in edge_index]
    gate_refs = {resources.get("clock_gate")}
    route_index = {record["id"]: record for record in system["routes"]}
    requirements = {route_index[ref].get("gpio_requirement_ref") for ref in resources["routes"] if ref in route_index}
    controllers = {record["controller_ref"] for record in system["gpio_requirements"] if record["id"] in requirements}
    gate_refs |= {record["id"] for record in system["clock_gates"] if record["instance_ref"] in controllers}
    gates = [record for record in system["clock_gates"] if record["id"] in gate_refs]
    gates.sort(key=lambda item: item["id"])
    selector_refs = {record["selector_ref"] for record in edges if record.get("selector_ref") is not None}
    selector_refs |= set(missing_refs)
    if snapshot:
        selector_refs |= set(snapshot.get("path_selections", {}))
    selectors = [selector_index[ref] for ref in sorted(selector_refs) if ref in selector_index]
    fields = {"section": "clocks", "nodes": nodes, "edges": edges, "gates": gates,
              "selectors": selectors, "active_path": active_path}
    if input_ref is not None:
        fields["clock_input_ref"] = input_ref
    gaps = [f"gap.selector.{ref}" for ref in missing_refs]
    return fields, status, reason, gaps


def frequency_value(value):
    if isinstance(value, bool):
        fail("result_invalid", "clock frequency is not numeric")
    if isinstance(value, int):
        return value
    fraction = Fraction(str(value))
    return {"num": fraction.numerator, "den": fraction.denominator}


def project_section(section: str, resolved: dict):
    if section == "capabilities":
        return project_capabilities(resolved)
    if section == "pins":
        return project_pins(resolved)
    if section == "resources":
        return project_resources(resolved)
    return project_clocks(resolved)


ARRAY_FIELDS = {
    "capabilities": ["items"],
    "pins": ["pads", "routes", "selectors", "pad_bonds"],
    "resources": ["irqs", "dma_requests", "dma_bindings", "selectors"],
    "clocks": ["nodes", "edges", "gates", "selectors"],
}


def cursor_key(context_ref: str, instance_ref: str, section: str, offset: int, limit: int,
               snapshot_fingerprint: str) -> str:
    payload = {"context_ref": context_ref, "instance_ref": instance_ref, "section": section,
               "offset": offset, "limit": limit, "snapshot": snapshot_fingerprint}
    return "page_" + hashlib.sha256(canonical(payload).encode("utf-8")).hexdigest()[:32]


def resolve_page(request: dict, resolved: dict, host: dict, total: int) -> tuple[int, int, str | None]:
    binding = resolved["binding"]
    arguments = request["arguments"]
    limit = arguments.get("limit", DEFAULT_PAGE_LIMIT)
    if "cursor" not in arguments:
        offset = 0
    else:
        cursor = arguments["cursor"]
        entry = host.get("cursors", {}).get(cursor)
        if not isinstance(entry, dict):
            fail("cursor_invalid", "cursor is not registered with this context")
        offset = entry.get("offset")
        limit = entry.get("limit")
        if (isinstance(offset, bool) or not isinstance(offset, int) or offset < 0
                or isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 64):
            fail("cursor_invalid", "cursor record has an invalid page position or size")
        expected = cursor_key(binding["context_ref"], arguments["instance_ref"], arguments["section"],
                              offset, limit, resolved["base"]["content_fingerprint"])
        if (cursor != expected
                or entry.get("context_ref") != binding["context_ref"]
                or entry.get("instance_ref") != arguments["instance_ref"]
                or entry.get("section") != arguments["section"]):
            fail("cursor_invalid", "cursor is bound to another context, instance or projection")
        if "limit" in arguments and arguments["limit"] != limit:
            fail("cursor_invalid", "cursor is bound to a different page size")
        if offset >= total:
            fail("cursor_invalid", "cursor points past the end of the projection")
    next_cursor = None
    if offset + limit < total:
        next_cursor = cursor_key(binding["context_ref"], arguments["instance_ref"],
                                 arguments["section"], offset + limit, limit,
                                 resolved["base"]["content_fingerprint"])
    return offset, limit, next_cursor


def project_dma_assignment(resolved: dict, query: dict) -> tuple[dict, list]:
    result = dict(direction=query["direction"], channel=query["channel"],
                  status="unknown", reason="dma_request_unmapped")
    series = resolved["series"]
    if series is None or "resources" not in resolved["binding"]["sections"]:
        return result, []
    mapping = series.dma_mapping(resolved["target"], query["direction"], query["channel"])
    if mapping is None:
        return result, []
    request, channel, binding = mapping
    result.update(channel=channel["native_name"], channel_ref=channel["id"],
                  request_ref=request["id"], signal=request["signal"])
    completion_irq = binding.get("completion_irq_ref", channel.get("completion_irq_ref"))
    if completion_irq is not None:
        result["completion_irq_ref"] = completion_irq
    if "selector_ref" in binding:
        result.update(selector_ref=binding["selector_ref"], selector_value=binding["value"])
    evidence = knowledge_refs(mapping)
    snapshot = resolved["base"].get("project_resources", {})
    uses = [row for row in snapshot.get("usages", []) if row["resource_ref"] == channel["id"]]
    if uses:
        result.update(status="conflict", reason="dma_channel_conflict", occupancy_source="project_snapshot")
        evidence.extend(snapshot["evidence_refs"])
        for use in uses:
            evidence.extend(use["evidence_refs"])
    elif query.get("declared_occupied"):
        result.update(status="conflict", reason="dma_channel_conflict", occupancy_source="user_declaration")
    elif channel["id"] in snapshot.get("coverage", []):
        result.update(status="known", reason=None, occupancy_source="project_snapshot")
        evidence.extend(snapshot["evidence_refs"])
    else:
        result["reason"] = "resource_coverage_missing"
    return result, evidence


def fact_evidence_locations(resolved: dict, refs: list) -> list:
    index = resolved["pkg"]["evidence"]
    locations = []
    for ref in refs:
        if ref["kind"] != "knowledge":
            continue
        record = index["evidence"].get(ref["ref"])
        if record is None or record["review"] != "source_checked":
            continue
        source = index["sources"][record["source_ref"]]
        locations.append(dict(evidence_ref=ref, title=source["title"],
                              source_version=source["version"], locator=record["locator"]))
        if len(locations) == 8:
            break
    return locations


def operation_facts(request: dict, host: dict, resolved: dict) -> dict:
    require_live_context(request, resolved)
    arguments = request["arguments"]
    target = resolved["target"]
    if arguments["instance_ref"] != target["instance"]:
        fail("instance_out_of_scope", "instance_ref is not the instance bound to this context")
    section = arguments["section"]
    dma_query = arguments.get("dma_assignment")
    if dma_query is not None:
        fields = empty_projection(section)
        assignment, assignment_evidence = project_dma_assignment(resolved, dma_query)
        projection = dict(fields, dma_assignment=assignment)
        status, reason, gaps, next_cursor = "known", None, [], None
    elif section not in resolved["binding"]["sections"]:
        fields, status, reason, gaps = empty_projection(section), "unknown", "section_not_covered", []
        offset, limit, next_cursor = 0, arguments.get("limit", DEFAULT_PAGE_LIMIT), None
        total = 0
        projection = fields
    else:
        fields, status, reason, gaps = project_section(section, resolved)
        items = [(name, value) for name in ARRAY_FIELDS[section]
                 for value in fields.get(name, [])]
        total = len(items)
        offset, limit, next_cursor = resolve_page(request, resolved, host, total)
        page = items[offset:offset + limit]
        projection = {key: (value if key not in ARRAY_FIELDS[section] else [])
                      for key, value in fields.items()}
        for name in ARRAY_FIELDS[section]:
            projection[name] = [value for field, value in page if field == name]
    include_evidence = arguments.get("include_evidence", False)
    evidence = assignment_evidence if dma_query is not None else []
    if include_evidence:
        # Prefer the actual mux routes on the returned page over other pad metadata.
        evidence.extend(knowledge_refs(projection.get("routes", [])))
    for name in ARRAY_FIELDS.get(section, []):
        evidence.extend(knowledge_refs(fields.get(name, [])))
    base = resolved["base"]
    for key in ("clock_inputs", "board_inputs", "project_resources"):
        evidence.extend(base.get(key, {}).get("evidence_refs", []))
    data = {
        "context_ref": resolved["binding"]["context_ref"],
        "instance_ref": arguments["instance_ref"],
        "status": status,
        "reason": reason,
        "projection": projection,
        "gap_refs": gaps[:64],
        "evidence_refs": dedupe_evidence(evidence)[:64],
    }
    if include_evidence:
        data["evidence_locations"] = fact_evidence_locations(resolved, data["evidence_refs"])
    if next_cursor:
        data["next_cursor"] = next_cursor
    return {
        "contract": CONTRACT,
        "request_id": request["request_id"],
        "operation": "facts",
        "data": data,
    }


# ---------------------------------------------------------------------------
# assess
# ---------------------------------------------------------------------------

def compose_configuration(profile: str, proposal: dict, defaults: dict) -> dict:
    configuration = dict(proposal)
    if profile not in ("hardware_config", "sdk_mapping"):
        return configuration
    missing = []
    if "max_abs_baud_error_ppm" not in configuration:
        if "max_abs_baud_error_ppm" in defaults:
            configuration["max_abs_baud_error_ppm"] = defaults["max_abs_baud_error_ppm"]
        else:
            missing.append("max_abs_baud_error_ppm")
    if "baud_tolerance_source_ref" not in configuration:
        if "baud_tolerance_source_ref" in defaults:
            configuration["baud_tolerance_source_ref"] = defaults["baud_tolerance_source_ref"]
        else:
            missing.append("baud_tolerance_source_ref")
    if missing:
        fail("assessment_input_missing",
             "the host context does not supply the checked inputs needed for a valid proposal",
             missing_inputs=missing)
    return configuration


@contextmanager
def executor_asset_root(directory: Path):
    """Yield a directory the frozen executor sees as containing ``hardware/``."""
    if (directory / "hardware" / "manifest.json").is_file():
        yield directory
        return
    if not (directory / "manifest.json").is_file():
        fail("package_unavailable", f"hardware package directory is not readable: {directory}")
    with tempfile.TemporaryDirectory(prefix="kb-local-query-") as temp:
        stage = Path(temp) / "hardware"
        materialize_directory(directory, stage)
        yield Path(temp)


def materialize_directory(source: Path, target: Path) -> None:
    try:
        os.symlink(source, target, target_is_directory=True)
        return
    except OSError:
        pass
    if os.name == "nt":
        process = subprocess.run(["cmd", "/c", "mklink", "/J", str(target), str(source)],
                                 capture_output=True, text=True)
        if process.returncode == 0:
            return
    shutil.copytree(source, target)


def write_input(directory: Path, name: str, value) -> None:
    engine.write_json(directory / name, value)


def run_executor(command: list[str], timeout: int) -> tuple[int, str, str]:
    try:
        process = subprocess.run(command, capture_output=True, encoding="utf-8",
                                 errors="replace", timeout=timeout, check=False)
    except subprocess.TimeoutExpired:
        fail("timeout", f"assessment executor exceeded {timeout} seconds")
    except OSError as exc:
        fail("query_failed", f"assessment executor could not start: {exc}")
    return process.returncode, process.stdout, process.stderr


def expected_scope_id(resolved: dict) -> str:
    return resolved["device"]["scope_ref"]


def verify_assessment_receipt(result: dict, resolved: dict, snapshot: dict, profile: str,
                              scope: str, registry: SchemaRegistry) -> None:
    release = resolved["release"]
    problems = []
    if result.get("contract") != QUERY_CONTRACT:
        problems.append("inner contract does not match")
    if result.get("package") != release["package"]:
        problems.append("inner package does not echo the release package")
    if result.get("target") != snapshot["target"]:
        problems.append("inner target does not echo the assessed target")
    data = result.get("data")
    if not isinstance(data, dict):
        problems.append("inner data is missing")
        data = {}
    if data.get("assessment_profile") != profile:
        problems.append("inner assessment_profile does not echo the request")
    if data.get("assessment_scope") != scope:
        problems.append("inner assessment_scope does not echo the request")
    if data.get("snapshot_ref") != snapshot["id"]:
        problems.append("inner snapshot_ref does not echo the proposal snapshot")
    if data.get("snapshot_fingerprint") != digest(snapshot):
        problems.append("inner snapshot_fingerprint does not match the proposal snapshot")
    if "gate_check" not in data:
        if data.get("release_ref") != release["id"]:
            problems.append("inner release_ref does not echo the release")
        if data.get("release_fingerprint") != digest(release):
            problems.append("inner release_fingerprint does not match the release")
        if data.get("ruleset_ref") != release["ruleset_ref"]:
            problems.append("inner ruleset_ref does not match the release")
        if data.get("scope_id") != expected_scope_id(resolved):
            problems.append("inner scope_id does not match the resolved device scope")
        if data.get("implementation_registry_ref") != engine.registry_ref():
            problems.append("inner implementation_registry_ref does not match the executor registry")
    errors = registry.errors(result, "ConfigAssessmentResponse", FIELD_SCHEMA)
    if errors:
        problems.append("inner receipt schema: " + errors[0])
    if problems:
        fail("result_invalid", "; ".join(problems))


def operation_assess(request: dict, host: dict, resolved: dict, registry: SchemaRegistry) -> dict:
    require_live_context(request, resolved)
    arguments = request["arguments"]
    profile = arguments["assessment_profile"]
    scope = arguments["assessment_scope"]
    binding = resolved["binding"]
    if profile != binding["assessment_profile"]:
        fail("assessment_profile_unavailable",
             f"host context is fixed to {binding['assessment_profile']}; request another profile")
    target = resolved["target"]
    if arguments["instance_ref"] != target["instance"]:
        fail("instance_out_of_scope", "instance_ref is not the instance bound to this context")
    snapshot_id = host.get("proposal_snapshot_id")
    if not isinstance(snapshot_id, str) or not re_match(SNAPSHOT_REF_PATTERN, snapshot_id):
        fail("assessment_input_missing", "host does not supply a valid proposal_snapshot_id",
             missing_inputs=["proposal_snapshot_id"])
    configuration = compose_configuration(profile, arguments["proposal"], binding.get("defaults", {}))
    snapshot = {
        "id": snapshot_id,
        "release_ref": resolved["release"]["id"],
        "target": target,
        "configuration": configuration,
        "release_fingerprint": digest(resolved["release"]),
    }
    for key in ("clock_inputs", "board_inputs", "project_resources"):
        if key in resolved["base"]:
            snapshot[key] = resolved["base"][key]
    errors = registry.errors(snapshot, "AssessmentSnapshot", FIELD_SCHEMA)
    if errors:
        fail("assessment_input_missing", "proposal cannot form a valid snapshot: " + errors[0])
    snapshot_fingerprint = digest(snapshot)
    request03 = {
        "contract": QUERY_CONTRACT,
        "packages": [resolved["release"]["package"]],
        "operation": "config_assessment",
        "arguments": {
            "target": target,
            "assessment_scope": scope,
            "snapshot_ref": snapshot["id"],
            "assessment_profile": profile,
            "snapshot_fingerprint": snapshot_fingerprint,
        },
    }
    errors = registry.errors(request03, "ConfigAssessmentRequest", FIELD_SCHEMA)
    if errors:
        fail("assessment_input_missing", "composed assessment request is invalid: " + errors[0])

    if resolved["series"] is None:
        result = assess_legacy(host, resolved, snapshot, request03)
    else:
        result = assess_series(host, resolved, snapshot, request03, registry)
    verify_assessment_receipt(result, resolved, snapshot, profile, scope, registry)
    data = {
        "context_ref": binding["context_ref"],
        "context_snapshot_ref": {
            "id": resolved["base"]["id"],
            "content_fingerprint": resolved["base"]["content_fingerprint"],
        },
        "snapshot_ref": {"id": snapshot["id"], "content_fingerprint": snapshot_fingerprint},
        "release_ref": {"id": resolved["release"]["id"], "content_fingerprint": digest(resolved["release"])},
        "sdk_binding_ref": resolved["release"].get("sdk_binding_ref"),
        "execution_profile": execution_profile(),
        "result": result,
    }
    return {
        "contract": CONTRACT,
        "request_id": request["request_id"],
        "operation": "assess",
        "data": data,
    }


def assess_series(host: dict, resolved: dict, snapshot: dict, request03: dict, registry: SchemaRegistry) -> dict:
    series = resolved["series"]
    release = resolved["release"]
    target = resolved["target"]
    pinned_ruleset = find_asset(host, "ruleset", release["ruleset_ref"])
    if pinned_ruleset is None:
        fail("package_unavailable", "host does not supply the selected series ruleset")
    ruleset = series_call(series.ruleset, pinned_ruleset, target)
    sdk_ref = release.get("sdk_binding_ref")
    pinned_sdk = find_asset(host, "sdk_binding", sdk_ref) if sdk_ref else None
    if sdk_ref is not None and pinned_sdk is None:
        fail("package_unavailable", "host does not supply the selected series SDK binding")
    with series.projected_hardware(target, resolved["peripheral"]["class"]) as (root, projected_package):
        projected_release = {
            **release, "package": projected_package, "format_version": engine.FORMAT,
            "structure_profile": engine.PROFILE, "ruleset_ref": engine.asset_ref(ruleset),
        }
        if pinned_sdk is not None:
            sdk_binding = series_call(series.sdk_binding, pinned_sdk, target, projected_package)
            projected_release.update(sdk_ref=sdk_binding["sdk_ref"], sdk_binding_ref=engine.asset_ref(sdk_binding))
            write_input(root, "sdk-binding.json", sdk_binding)
        else:
            projected_release.pop("sdk_ref", None)
            projected_release.pop("sdk_binding_ref", None)
        projected_snapshot = dict(snapshot, release_fingerprint=digest(projected_release))
        arguments = request03["arguments"]
        projected_request = dict(request03, packages=[projected_package],
                                 arguments=dict(arguments, snapshot_fingerprint=digest(projected_snapshot)))
        write_input(root, "release.json", projected_release)
        write_input(root, "snapshot.json", projected_snapshot)
        write_input(root, "ruleset.json", ruleset)
        result = engine.assessment(root, projected_request)
        verify_assessment_receipt(result, dict(resolved, release=projected_release), projected_snapshot,
                                  arguments["assessment_profile"], arguments["assessment_scope"], registry)
    result["package"] = release["package"]
    data = result["data"]
    data["snapshot_fingerprint"] = request03["arguments"]["snapshot_fingerprint"]
    data.update(release_ref=release["id"], release_fingerprint=digest(release), ruleset_ref=release["ruleset_ref"])
    return result


def assess_legacy(host: dict, resolved: dict, snapshot: dict, request03: dict) -> dict:
    ruleset_asset = find_asset(host, "ruleset", resolved["release"]["ruleset_ref"])
    if ruleset_asset is None:
        fail("package_unavailable", "host does not supply the ruleset named by release.ruleset_ref")
    ruleset = load_ruleset_asset(ruleset_asset, resolved["release"]["ruleset_ref"])
    if ruleset["implementation_registry_ref"] != engine.registry_ref():
        fail("package_incompatible", "ruleset was built for another implementation registry")
    sdk_binding = None
    if resolved["release"].get("sdk_binding_ref"):
        sdk_asset = find_asset(host, "sdk_binding", resolved["release"]["sdk_binding_ref"])
        if sdk_asset is not None:
            sdk_binding = load_sdk_asset(sdk_asset, resolved["release"]["sdk_binding_ref"])

    executor = host.get("executor") or {}
    executor_path = Path(executor.get("path") or (TOOLS / "kbq_assessment.py"))
    python = executor.get("python") or sys.executable
    with tempfile.TemporaryDirectory(prefix="kb-local-query-inputs-") as temp:
        inputs = Path(temp)
        write_input(inputs, "release.json", resolved["release"])
        write_input(inputs, "snapshot.json", snapshot)
        write_input(inputs, "ruleset.json", ruleset)
        if sdk_binding is not None:
            write_input(inputs, "sdk-binding.json", sdk_binding)
        request_path = inputs / "assessment-request.json"
        write_input(inputs, "assessment-request.json", request03)
        with executor_asset_root(Path(resolved["hardware_asset"]["directory"])) as asset_root:
            command = [python, "-B", str(executor_path), "config_assessment",
                       str(asset_root), str(request_path), "--inputs", str(inputs)]
            code, stdout, stderr = run_executor(command, host.get("timeout_s", 30))
    for line in stderr.splitlines():
        if line.strip():
            diagnose("executor-stderr", line)
    if not stdout.strip():
        fail("result_invalid", f"assessment executor produced no receipt (exit {code})")
    try:
        result = engine.parse_json(stdout)
    except ValueError as exc:
        fail("result_invalid", f"assessment executor receipt is not valid JSON: {exc}")
    if isinstance(result, dict) and "error" in result:
        code_value = (result.get("error") or {}).get("code", "unknown")
        detail = "; ".join(item.get("detail", "")
                           for item in (result.get("error") or {}).get("diagnostics", [])[:2])
        if code_value == "invalid_request":
            fail("invalid_request", f"executor rejected the composed request: {detail}")
        if code_value == "unsupported_contract":
            fail("package_incompatible", f"executor rejected the contract: {detail}")
        fail("query_failed", f"executor protocol error {code_value}: {detail}")
    if not isinstance(result, dict):
        fail("result_invalid", "assessment executor receipt is not an object")
    return result


# ---------------------------------------------------------------------------
# evidence
# ---------------------------------------------------------------------------

def catalog_entry(host: dict, ref: dict) -> dict | None:
    for entry in host.get("evidence_catalog", []):
        if not isinstance(entry, dict):
            continue
        if entry.get("kind") == ref["kind"] and entry.get("ref") == ref["ref"]:
            return entry
    return None


def operation_evidence(request: dict, host: dict, resolved: dict) -> dict:
    require_live_context(request, resolved)
    ref = request["arguments"]["evidence_ref"]
    issued = {(item["kind"], item["ref"]) for item in resolved["binding"].get("issued_evidence_refs", [])}
    if (ref["kind"], ref["ref"]) not in issued:
        fail("evidence_out_of_scope", "evidence_ref was not returned by this context")
    if ref["kind"] == "knowledge":
        record = resolved["pkg"]["evidence"]["evidence"].get(ref["ref"])
        if record is None:
            fail("package_corrupt", "issued knowledge evidence is not defined by the package")
        source = resolved["pkg"]["evidence"]["sources"].get(record["source_ref"])
        if source is None:
            fail("package_corrupt", "issued knowledge evidence has no source record")
        source_version, title, locator = source["version"], source["title"], record["locator"]
        open_ref = host.get("originals", {}).get(f"knowledge:{ref['ref']}")
        if open_ref is not None and (not isinstance(open_ref, str) or not re_match(ID_PATTERN, open_ref)):
            fail("invalid_request", "host.originals entry is not a valid open reference")
    elif ref["kind"] == "sdk_binding":
        sdk_ref = resolved["release"].get("sdk_binding_ref")
        asset = find_asset(host, "sdk_binding", sdk_ref) if sdk_ref else None
        if asset is None:
            fail("evidence_out_of_scope", "no SDK binding asset is available for this context")
        if resolved["series"] is None:
            binding = load_sdk_asset(asset, sdk_ref)
        else:
            binding = series_call(resolved["series"].sdk_binding, asset, resolved["target"],
                                  resolved["release"]["package"])
        record = {item["id"]: item for item in binding["evidence"]}.get(ref["ref"])
        sources = {item["id"]: item for item in binding["sources"]}
        if record is None or record["source_ref"] not in sources:
            fail("evidence_out_of_scope", "SDK evidence is not defined by the bound asset")
        source = sources[record["source_ref"]]
        source_version, title, locator = source["version"], source["title"], record["locator"]
        open_ref = host.get("originals", {}).get(f"sdk_binding:{ref['ref']}")
    else:
        entry = catalog_entry(host, ref)
        if entry is None:
            fail("evidence_out_of_scope", "host does not resolve this project or board evidence reference")
        source_version = entry.get("source_version")
        title = entry.get("title")
        locator = entry.get("locator")
        open_ref = entry.get("open_ref")
        if entry.get("original_status") == "missing":
            open_ref = None
        if not all(isinstance(value, str) and value for value in (source_version, title, locator)):
            fail("invalid_request", "host.evidence_catalog entry is missing source_version, title or locator")
    data = {
        "context_ref": resolved["binding"]["context_ref"],
        "evidence_ref": {"kind": ref["kind"], "ref": ref["ref"]},
        "source_version": source_version,
        "title": title,
        "locator": locator,
    }
    if open_ref:
        data["original_status"] = "available"
        data["open_ref"] = open_ref
    else:
        data["original_status"] = "missing"
    return {
        "contract": CONTRACT,
        "request_id": request["request_id"],
        "operation": "evidence",
        "data": data,
    }


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def verify_receipt(request: dict, receipt: dict, host: dict | None = None) -> list[str]:
    """Check the outer receipt identity against the request it answers."""
    problems = []
    if receipt.get("contract") != CONTRACT:
        problems.append("receipt contract does not echo the request contract")
    if receipt.get("request_id") != request.get("request_id"):
        problems.append("receipt request_id does not echo the request")
    if "error" in receipt:
        return problems
    arguments = request["arguments"]
    operation = arguments["operation"]
    if receipt.get("operation") != operation:
        problems.append("receipt operation does not echo the request operation")
    data = receipt.get("data")
    if not isinstance(data, dict):
        problems.append("receipt data is missing")
        return problems
    if operation == "context":
        if host is not None and data.get("context_ref") != host["context"]["context_ref"]:
            problems.append("receipt context_ref does not match the host binding")
        return problems
    if data.get("context_ref") != arguments.get("context_ref"):
        problems.append("receipt context_ref does not echo the request")
    if operation == "facts":
        if data.get("instance_ref") != arguments["instance_ref"]:
            problems.append("receipt instance_ref does not echo the request")
        projection = data.get("projection")
        if not isinstance(projection, dict) or projection.get("section") != arguments["section"]:
            problems.append("receipt projection does not echo the requested section")
    elif operation == "assess" and host is not None:
        snapshot_ref = data.get("snapshot_ref")
        if (not isinstance(snapshot_ref, dict)
                or snapshot_ref.get("id") != host.get("proposal_snapshot_id")):
            problems.append("receipt snapshot_ref does not match the proposal snapshot")
    elif operation == "evidence":
        if data.get("evidence_ref") != arguments["evidence_ref"]:
            problems.append("receipt evidence_ref does not echo the request")
    return problems


def dispatch(request: dict, host: dict, registry: SchemaRegistry) -> dict:
    operation = request["arguments"]["operation"]
    if operation == "context":
        resolved = resolve_binding(host, registry)
        return operation_context(request, host, resolved)
    resolved = resolve_binding(host, registry)
    if operation == "facts":
        return operation_facts(request, host, resolved)
    if operation == "assess":
        return operation_assess(request, host, resolved, registry)
    return operation_evidence(request, host, resolved)


def emit(receipt: dict, registry: SchemaRegistry) -> bool:
    text = canonical(receipt)
    size = len(text.encode("utf-8"))
    errors = registry.errors(receipt)
    if size <= MAX_RECEIPT_BYTES and not errors:
        sys.stdout.write(text)
        return True
    detail = (f"receipt is {size} bytes; limit is {MAX_RECEIPT_BYTES} bytes"
              if size > MAX_RECEIPT_BYTES
              else "receipt schema: " + (errors[0] if errors else "unknown"))
    fallback = error_receipt(receipt.get("request_id", "invalid-request"),
                             receipt.get("operation"), "result_invalid", detail)
    sys.stdout.write(canonical(fallback))
    diagnose("result_invalid", detail)
    return False


def main(argv=None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        registry = SchemaRegistry()
    except Exception as exc:  # the fixed entry still answers when packaging is incomplete
        detail = f"local Schema registry unavailable: {type(exc).__name__}: {exc}"
        diagnose("package_unavailable", detail)
        sys.stdout.write(canonical(error_receipt("invalid-request", None,
                                                  "package_unavailable", detail)))
        return 3
    if argv:
        detail = "the fixed entry accepts no arguments; pass the host invocation on stdin"
        diagnose("invalid_request", detail)
        emit(error_receipt("invalid-request", None, "invalid_request", detail), registry)
        return 2
    raw = sys.stdin.buffer.read(MAX_INVOCATION_BYTES + 1)
    if len(raw) > MAX_INVOCATION_BYTES:
        detail = f"host invocation exceeds {MAX_INVOCATION_BYTES} bytes"
        diagnose("invalid_request", detail)
        emit(error_receipt("invalid-request", None, "invalid_request", detail), registry)
        return 2
    request = None
    request_id = "invalid-request"
    operation = None
    try:
        document = parse_invocation(raw)
        request = document["request"]
        request_id = safe_request_id(request)
        operation = safe_operation(request)
        request = validate_request(request, registry)
        host = load_host(document["host"])
        context = host["context"]
        release = context.get("release") if isinstance(context, dict) else None
        if isinstance(release, dict) and release.get("format_version") == SERIES_FORMAT:
            registry = SchemaRegistry(series=True)
        receipt = dispatch(request, host, registry)
        problems = verify_receipt(request, receipt, host)
        if problems:
            fail("result_invalid", "; ".join(problems))
        return 0 if emit(receipt, registry) else 3
    except Failure as failure:
        diagnose(failure.code, failure.detail)
        receipt = error_receipt(request_id, operation, failure.code, failure.detail,
                                failure.missing_inputs)
        emit(receipt, registry)
        return failure.exit_code
    except Exception as exc:  # pragma: no cover - defensive boundary
        detail = f"adapter failure: {type(exc).__name__}: {exc}"
        diagnose("query_failed", detail)
        emit(error_receipt(request_id, operation, "query_failed", detail), registry)
        return 3


if __name__ == "__main__":
    sys.exit(main())
