"""Semantic checks for the MDK target used by the peripheral workflow."""

from collections import Counter
import json
from pathlib import Path
import re
import xml.etree.ElementTree as ET


COMMON = "./TargetOption/TargetCommonOption/"
ARM = "./TargetOption/TargetArmAds/"
C_FLAGS = ARM + "Cads/VariousControls/"
LINKER = ARM + "LDads/"
NUMBER = r"(?:0[xX][0-9A-Fa-f]+|[0-9]+)"
REGION = re.compile(rf"(?m)^[ \t]*([A-Za-z_]\w*)[ \t]+({NUMBER})[ \t]+({NUMBER})(?=[ \t\r\n{{])")
FLASH_PACK = re.compile(r"-FP0\(\$\$Device:([^$]+)\$([^()]+\.FLM)\)", re.IGNORECASE)
PACK_ID = re.compile(r"([\w-]+)\.([\w-]+)\.(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)")
COMPILED_TYPES = {".c": "1", ".s": "2", ".cpp": "7", ".o": "3", ".lib": "4"}


def node_text(node, path):
    return node.findtext(path, "").strip()


def parts(text, delimiter):
    return [value.strip() for value in text.split(delimiter) if value.strip()]


def path_at(base, value):
    return (base / value.strip('"').replace("\\", "/")).resolve()


def contains(outer, inner):
    return outer and inner and outer[1] > 0 and inner[1] > 0 and (
        outer[0] <= inner[0] and inner[0] + inner[1] <= outer[0] + outer[1]
    )


def macro_definition(token):
    name, separator, value = token.partition("=")
    return name.strip(), value.strip() if separator else None


def read_plan(file, root, project, target_name):
    try:
        plan = json.loads(file.read_text(encoding="utf-8-sig"))
        if (plan["modelFormat"] != "mcu-generation-model/1" or plan["command"] != "plan"
                or plan["status"] != "ok" or plan["ide"]["id"] != "MDK-ARM"
                or Path(plan["projectRoot"]).resolve() != root
                or path_at(root, plan["ide"]["projectFile"]) != project
                or plan["request"]["projectName"] != target_name):
            raise ValueError("Generation plan does not describe this MDK project and target")
        linker, = [file for file in plan["files"] if file["role"] == "linker"]
        params = linker["params"]
        mdk = plan["codegen"]["mdk"]
        return {
            "groups": {group["name"]: Counter(path_at(project.parent, name) for name in group["files"])
                       for group in plan["groups"]},
            "includes": [path_at(project.parent, name) for name in plan["includes"]],
            "defines": {macro_definition(token) for token in plan["defines"]},
            "device": plan["target"]["device"],
            "pack": mdk["packId"],
            "algorithm": mdk["flashAlgorithm"].replace("\\", "/"),
            "flash_bytes": int(mdk["flashBytes"]),
            "scatter": path_at(root, linker["target"]),
            "load_name": params["loadRegion"],
            "rom": (int(params["rom"]["base"], 0), int(params["rom"]["size"])),
            "ram": (int(params["ram"]["base"], 0), int(params["ram"]["size"])),
        }
    except (KeyError, TypeError, AttributeError) as exc:
        raise ValueError("Invalid MDK generation plan") from exc


def check_groups(target, project, entries, planned, report):
    groups = target.findall("./Groups/Group")
    actual = {}
    for group in groups:
        name = node_text(group, "GroupName")
        if not name or name in actual:
            report("mdk-group-name", f"Groups/Group/GroupName is empty or duplicated: {name!r}")
        paths = Counter()
        actual[name] = paths
        for file in group.findall("./Files/File"):
            value = node_text(file, "FilePath")
            if not value:
                report("mdk-source-path", f"{name}/Files/File/FilePath is empty")
                continue
            path = path_at(project.parent, value)
            paths[path] += 1
            label = node_text(file, "FileName")
            if (planned or label) and label != path.name:
                report("mdk-source-name", f"{name}/Files/File/FileName does not match {value}")
            expected_type = COMPILED_TYPES.get(path.suffix.lower())
            valid_types = {"1", "8"} if expected_type == "1" and not planned else {expected_type}
            if expected_type and node_text(file, "FileType") not in valid_types:
                report("mdk-source-type", f"{name}/Files/File/FileType does not match {value}")
            if (planned or any(entries.get(path, ()))) and not path.is_file():
                report("mdk-source-path", f"{name}/Files/File/FilePath does not exist: {value}")
    for path, registrations in entries.items():
        if len(registrations) > 1:
            report("mdk-source-duplicate", f"Groups/Files/FilePath is registered more than once: {path}")
    startup = [path for path, registrations in entries.items()
               if any(registrations) and path.suffix.lower() in {".s", ".asm"}
               and path.stem.lower().startswith("startup")]
    if len(startup) != 1:
        report("mdk-startup", "Groups/Files must identify one enabled startup assembly source",
               severity="error" if planned else "warning")
    if planned and (actual != planned["groups"]
                    or any(not all(registrations) for registrations in entries.values())):
        report("mdk-plan-groups", "Groups/Files or IncludeInBuild differs from the generation plan")


def check_compiler(target, project, planned, required, report):
    includes = []
    for value in parts(node_text(target, C_FLAGS + "IncludePath"), ";"):
        if "$" in value or "%" in value:
            report("mdk-include-unresolved", f"Cads/VariousControls/IncludePath has a variable: {value}",
                   severity="warning")
            continue
        path = path_at(project.parent, value)
        includes.append(path)
        if not path.is_dir():
            report("mdk-include-path", f"Cads/VariousControls/IncludePath does not exist: {value}")
    macros = {}
    for token in parts(node_text(target, C_FLAGS + "Define"), ","):
        name, value = macro_definition(token)
        if not re.fullmatch(r"[A-Za-z_]\w*", name) or (name in macros and macros[name] != value):
            report("mdk-define", f"Cads/VariousControls/Define contains an invalid or conflicting macro: {token}")
        macros[name] = value
    for name in parts(node_text(target, C_FLAGS + "Undefine"), ","):
        macros.pop(name, None)
    for token in required:
        name, value = macro_definition(token)
        if name not in macros or (value is not None and macros[name] != value):
            report("mdk-required-define", f"Cads/VariousControls/Define requires {token}")
    if planned and includes != planned["includes"]:
        report("mdk-plan-includes", "Cads/VariousControls/IncludePath differs in paths or search order")
    if planned and set(macros.items()) != planned["defines"]:
        report("mdk-plan-defines", "Cads/VariousControls/Define or Undefine differs from the generation plan")
    if any(node_text(cads, "VariousControls/" + key)
           for cads in target.findall("./Groups//Cads") for key in ("Define", "Undefine", "IncludePath", "MiscControls")):
        report("mdk-compiler-overrides", "Review effective C settings in group or file overrides",
               severity="error" if planned else "warning")
    if re.search(r"(?:^|\s)[-/][IDU]\s*\S", node_text(target, C_FLAGS + "MiscControls")):
        report("mdk-compiler-overrides", "Review include paths or macros in Cads/VariousControls/MiscControls",
               severity="error" if planned else "warning")


def check_scatter(target, root, project, planned, report):
    value = node_text(target, LINKER + "ScatterFile")
    if not value or node_text(target, LINKER + "useFile") != "1" or node_text(target, LINKER + "umfTarg") == "1":
        report("mdk-linker-config", "LDads must select an explicit ScatterFile with useFile enabled",
               severity="error" if planned else "warning")
        return None
    path = path_at(project.parent, value)
    if (not path.is_relative_to(root) and planned) or not path.is_file():
        report("mdk-linker-path", f"LDads/ScatterFile cannot be read: {value}")
        return None
    content = re.sub(r"/\*[\s\S]*?\*/|//[^\n]*|;[^\n]*", "",
                     path.read_text(encoding="utf-8-sig", errors="replace"))
    regions = {name: (int(base, 16 if base.lower().startswith("0x") else 10),
                      int(size, 16 if size.lower().startswith("0x") else 10))
               for name, base, size in REGION.findall(content)}
    load_name = planned["load_name"] if planned else "LR_IROM1"
    load = regions.get(load_name)
    if planned and (path != planned["scatter"] or load != planned["rom"]
                    or regions.get("ER_IROM1") != planned["rom"] or regions.get("RW_IRAM1") != planned["ram"]):
        report("mdk-plan-scatter", "LDads/ScatterFile or its ROM/RAM regions differ from the generation plan")
    elif not load:
        report("mdk-scatter-unverified", f"Review load regions in {value}", severity="warning")
    cpu = node_text(target, COMMON + "Cpu")
    for name, region in (("IROM", load), ("IRAM", regions.get("RW_IRAM1"))):
        match = re.search(rf"\b{name}\(({NUMBER})\s*,\s*({NUMBER})\)", cpu)
        if match and region and not contains(tuple(int(n, 0) for n in match.groups()), region):
            report("mdk-memory-range", f"ScatterFile region exceeds TargetCommonOption/Cpu {name}")
        elif planned and (not match or tuple(int(n, 0) for n in match.groups()) != planned["rom" if name == "IROM" else "ram"]):
            report("mdk-plan-memory", f"TargetCommonOption/Cpu {name} differs from the generation plan")
    return load


def check_pack(pack_root, pack_id, device, algorithm, flash_range, report):
    identity = PACK_ID.fullmatch(pack_id)
    if not identity:
        report("mdk-pack-unavailable", f"Cannot locate a versioned pack from PackID {pack_id!r}", severity="warning")
        return
    vendor, name, version = identity.groups()
    installed = path_at(pack_root.resolve(), f"{vendor}/{name}/{version}")
    pdsc = installed / f"{vendor}.{name}.pdsc"
    if not installed.is_relative_to(pack_root.resolve()) or not pdsc.is_file():
        report("mdk-pack-unavailable", f"PackID {pack_id} has no installed PDSC under {pack_root}", severity="warning")
        return
    tree = ET.parse(pdsc).getroot()
    parents = {child: parent for parent in tree.iter() for child in parent}
    candidates = [node for node in tree.findall("./devices//*")
                  if node.get("Dname") == device or node.get("Dvariant") == device]
    for node in candidates:
        while node is not None:
            algorithm_node = next((child for child in node.findall("algorithm")
                                   if child.get("name", "").replace("\\", "/") == algorithm), None)
            if algorithm_node is not None:
                try:
                    declared = tuple(int(algorithm_node.attrib[key], 0) for key in ("start", "size"))
                except (KeyError, ValueError):
                    break
                alg_file = path_at(installed, algorithm)
                if contains(declared, flash_range) and alg_file.is_relative_to(installed) and alg_file.is_file():
                    return
                break
            node = parents.get(node)
    report("mdk-pack-algorithm", f"FlashDriverDll algorithm {algorithm} or range is unavailable for {device} in {pack_id}")


def check_flash(target, planned, load, pack_root, report):
    device = node_text(target, COMMON + "Device")
    pack = node_text(target, COMMON + "PackID")
    if not device:
        report("mdk-device", "TargetCommonOption/Device is missing")
    if planned and (device, pack) != (planned["device"], planned["pack"]):
        report("mdk-plan-device-pack", "TargetCommonOption/Device or PackID differs from the generation plan")
    raw = node_text(target, COMMON + "FlashDriverDll")
    pointer = FLASH_PACK.search(raw)
    start = re.search(r"(?:^|\s)-FS([0-9A-Fa-f]+)(?=\s|\))", raw)
    size = re.search(r"(?:^|\s)-FL([0-9A-Fa-f]+)(?=\s|\))", raw)
    if not (pointer and start and size and re.search(r"(?:^|[\s(])-FN1(?=\s|\))", raw)):
        report("mdk-flash-unverified", "Review FlashDriverDll: expected one Pack .FLM and explicit -FS/-FL",
               severity="error" if planned else "warning")
        return
    algorithm = pointer[2].replace("\\", "/")
    label = re.search(r"(?:^|\s)-FF0([^\s)]+)", raw)
    if not label or label[1].casefold() != Path(algorithm).stem.casefold():
        report("mdk-flash-label", "FlashDriverDll -FF0 does not match the -FP0 algorithm file")
    flash_range = (int(start[1], 16), int(size[1], 16))
    if pointer[1] != device:
        report("mdk-flash-device", "FlashDriverDll $$Device does not match TargetCommonOption/Device")
    if planned and (algorithm != planned["algorithm"] or flash_range[1] != planned["flash_bytes"]):
        report("mdk-plan-flash-algorithm", "FlashDriverDll algorithm or size differs from the generation plan")
    if load and not contains(flash_range, load):
        report("mdk-flash-coverage", "FlashDriverDll -FS/-FL does not cover the scatter load region")
    if pack_root is not None and pointer[1] == device:
        check_pack(pack_root, pack, device, algorithm, flash_range, report)


def check_mdk_configuration(root, project, target, entries, args, add):
    path = project.relative_to(root).as_posix()

    def report(rule, message, *, severity="error"):
        add(rule, path, message, severity=severity)

    planned = read_plan(args.generation_plan, root, project, args.target) if args.generation_plan else None
    if any("{{" in value or "<%" in value for value in target.itertext()):
        report("mdk-placeholder", "Target contains an unrendered template placeholder")
    check_groups(target, project, entries, planned, report)
    check_compiler(target, project, planned, args.require_define, report)
    load = check_scatter(target, root, project, planned, report)
    check_flash(target, planned, load, args.pack_root, report)
    out = node_text(target, COMMON + "OutputDirectory")
    name = node_text(target, COMMON + "OutputName")
    if (not out or not name or node_text(target, COMMON + "CreateExecutable") != "1"
            or node_text(target, COMMON + "CreateHexFile") != "1"
            or (planned and (name != args.target or not path_at(project.parent, out).is_relative_to(root)))):
        report("mdk-output", "Review TargetCommonOption output directory, name, executable and HEX settings",
               severity="error" if planned else "warning")
