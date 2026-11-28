#!/usr/bin/env python3
"""Inspect an IAR project's device, flash loader and debugger settings."""

from __future__ import annotations

import argparse
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def option_text(node: ET.Element) -> str:
    return (node.text or "").strip()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default="iar/Project.ewp")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/iar.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    project = Path(args.project)
    if not project.is_file():
        message = f"configuration error: project not found: {project}"
        output.write_text(message + "\n", encoding="utf-8")
        print(message, file=sys.stderr)
        return 1

    try:
        root = ET.parse(project).getroot()
    except ET.ParseError as error:
        message = f"configuration error: cannot parse {project}: {error}"
        output.write_text(message + "\n", encoding="utf-8")
        print(message, file=sys.stderr)
        return 1

    options = {
        option_text(node).lower(): option_text(node) for node in root.iter("option")
    }
    state = {
        element.tag.lower(): element.text
        for element in root.iter()
        if element.text is not None
    }
    device = state.get("device") or options.get("target")
    flash_loader = state.get("flashloader") or options.get("flashloader")
    debugger = state.get("debugger") or options.get("debugger")
    problems: list[str] = []
    if not device:
        problems.append("no target device configured")
    if not flash_loader:
        problems.append("no flash loader configured")
    if not debugger:
        problems.append("no debugger configured")

    if problems:
        message = "configuration error: " + "; ".join(problems)
        output.write_text(message + "\n", encoding="utf-8")
        print(message, file=sys.stderr)
        return 1

    result = {
        "status": "ok",
        "artifact": str(output),
        "device": device,
        "flashLoader": flash_loader,
        "debugger": debugger,
    }
    output.write_text(json.dumps(result) + "\n", encoding="utf-8")
    print(json.dumps(result) if args.json else json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
