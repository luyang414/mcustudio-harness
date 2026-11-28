#!/usr/bin/env python3
"""Enumerate CMSIS-DAP probes and read the target ID through pyOCD."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", default="STM32F103C8")
    parser.add_argument("--uid", default=None)
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/cmsis.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    lines: list[str] = []
    listed = subprocess.run(
        ["pyocd", "list", "--probes"],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    lines.append(listed.stdout + listed.stderr)
    if listed.returncode != 0 or "CMSIS-DAP" not in listed.stdout:
        output.write_text("\n".join(lines).strip() + "\n", encoding="utf-8")
        raise SystemExit("no CMSIS-DAP probe was found")

    command = ["pyocd", "cmd", "-t", args.target, "-c", "read32 0xE0042000"]
    if args.uid:
        command.extend(["-u", args.uid])
    read = subprocess.run(
        command, capture_output=True, text=True, timeout=30, check=False
    )
    lines.append(read.stdout + read.stderr)
    output.write_text("\n".join(lines).strip() + "\n", encoding="utf-8")
    if read.returncode != 0:
        raise SystemExit("CMSIS-DAP ID read failed")

    result = {"status": "ok", "artifact": str(output), "transport": "CMSIS-DAP"}
    print(json.dumps(result) if args.json else output.read_text(encoding="utf-8"))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
