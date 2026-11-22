"""Inspect IAR configurations and their executable output hints without IarBuild."""

import argparse
import json
from pathlib import Path, PureWindowsPath
import xml.etree.ElementTree as ET


ARTIFACT_SUFFIXES = {".out", ".elf", ".axf", ".hex", ".bin", ".srec", ".s19", ".map"}


def executable_directory(project, value):
    if not value:
        return None
    normalized = value.replace("\\", "/")
    prefix = "$PROJ_DIR$"
    if normalized == prefix or normalized.startswith(prefix + "/"):
        normalized = normalized[len(prefix):].lstrip("/") or "."
    if "$" in normalized or (PureWindowsPath(normalized).drive and not Path(normalized).is_absolute()):
        return None
    return str((project.parent / normalized).resolve())


def inspect(project, selected):
    if project.suffix.lower() != ".ewp" or not project.is_file():
        raise ValueError(f"expected an existing .ewp file: {project}")
    root = ET.parse(project).getroot()
    if root.tag != "project":
        raise ValueError("expected a project element")
    configurations = {}
    for node in root.findall("configuration"):
        name = (node.findtext("name") or "").strip()
        if not name:
            raise ValueError("configuration has no name")
        if name in configurations:
            raise ValueError(f"duplicate configuration: {name}")
        paths = [
            (option.findtext("state") or "").strip()
            for settings in node.findall("settings")
            if settings.findtext("name") == "General"
            for option in settings.findall("data/option")
            if option.findtext("name") == "ExePath"
        ]
        configurations[name] = {
            "name": name,
            "toolchain": node.findtext("toolchain/name"),
            "exe_path_hints": paths,
            "exe_directory": executable_directory(project, paths[0]) if len(paths) == 1 else None,
        }

    if not configurations:
        raise ValueError("project contains no configurations")
    if selected is not None and selected not in configurations:
        raise ValueError(f"unknown configuration: {selected}")

    candidates = []
    if selected is not None and (directory := configurations[selected]["exe_directory"]):
        output = Path(directory)
        if output.is_dir():
            candidates = sorted(
                str(path.resolve()) for path in output.iterdir()
                if path.is_file() and path.suffix.lower() in ARTIFACT_SUFFIXES
            )
    return {
        "project": str(project),
        "configurations": list(configurations.values()),
        "selected": selected,
        "artifact_candidates": candidates,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("--configuration", help="Select an exact configuration for artifact discovery")
    args = parser.parse_args()
    try:
        report = inspect(args.project.resolve(), args.configuration)
    except ET.ParseError as error:
        parser.exit(2, f"iar_project: invalid project XML: {error}\n")
    except (OSError, ValueError, RuntimeError) as error:
        parser.exit(2, f"iar_project: {error}\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
