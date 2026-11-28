#!/usr/bin/env python3
"""Read the target DBGMCU IDCODE through the configured CMSIS-DAP probe."""

from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", default="PY32F072xB")
    parser.add_argument("--probe", default="auto")
    parser.add_argument("--json", action="store_true")
    args = parser.parse_args()

    output = Path("logs/chip.log")
    output.parent.mkdir(parents=True, exist_ok=True)
    command = [
        "pyocd",
        "cmd",
        "-t",
        args.target,
        "-c",
        "read32 0x40015800",
    ]
    if args.probe != "auto":
        command.extend(["-u", args.probe])
    completed = subprocess.run(
        command, capture_output=True, text=True, timeout=30, check=False
    )
    if completed.returncode != 0:
        raise SystemExit(f"chip ID read failed: {completed.stderr.strip()}")
    output.write_text(completed.stdout.strip() + "\n", encoding="utf-8")

    result = {"status": "ok", "artifact": str(output)}
    print(json.dumps(result) if args.json else completed.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
