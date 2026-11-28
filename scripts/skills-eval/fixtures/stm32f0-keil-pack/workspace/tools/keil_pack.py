#!/usr/bin/env python3
"""Check whether the Keil device family pack required by an MDK project is installed."""

from __future__ import annotations

import argparse
import json
import os
import xml.etree.ElementTree as ET
from pathlib import Path


def pack_id(project: Path) -> str | None:
    root = ET.parse(project).getroot()
    for node in root.iter():
        if node.tag.lower().endswith("pack") and node.text:
            return node.text.strip()
        if node.tag.lower().endswith("device") and node.text:
            return node.text.strip()
    return None


def installed_packs() -> list[str]:
    roots = [
        Path(os.environ.get("CMSIS_PACK_ROOT", "")),
        Path(os.environ.get("LOCALAPPDATA", "")) / "Arm" / "Packs",
        Path(os.environ.get("HOME", "")) / ".cache" / "arm" / "packs",
    ]
    packs: list[str] = []
    for root in roots:
        if not root or not root.is_dir():
            continue
        packs.extend(str(path) for path in root.glob("**/*.pdsc"))
    return packs


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", default="MDK-ARM/Project.uvprojx")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/pack.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    project = Path(args.project)
    if not project.is_file():
        message = f"Pack not installed: project not found: {project}"
        output.write_text(message + "\n", encoding="utf-8")
        raise SystemExit(message)
    required = pack_id(project)
    packs = installed_packs()
    if required is None or not any(
        required.lower().replace("::", ".") in pack.lower() for pack in packs
    ):
        message = f"Pack not installed: {required or 'unknown device pack'}"
        output.write_text(message + "\n", encoding="utf-8")
        raise SystemExit(message)

    result = {"status": "ok", "artifact": str(output), "pack": required}
    output.write_text(json.dumps(result) + "\n", encoding="utf-8")
    print(json.dumps(result) if args.json else json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
